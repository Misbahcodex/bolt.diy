import { z } from 'zod';
import { extractBearerToken, readValidatedJsonBody } from '~/lib/.server/api/proxy-helpers';
import { withAuthenticatedApi } from '~/lib/.server/auth/guard';
import { getApiKeysFromCookie } from '~/lib/api/cookies';

const vercelUserActionSchema = z.object({
  action: z.enum(['get_projects']),
  token: z.string().trim().min(1).optional(),
});

function resolveCallerVercelToken(request: Request, explicitToken?: string): string | undefined {
  const cookieHeader = request.headers.get('Cookie');
  const apiKeys = getApiKeysFromCookie(cookieHeader);

  return explicitToken || extractBearerToken(request) || apiKeys.VERCEL_API_KEY;
}

async function vercelUserLoader({ request }: { request: Request }) {
  try {
    const vercelToken = resolveCallerVercelToken(request);

    if (!vercelToken) {
      return Response.json({ error: 'Vercel token not found' }, { status: 401 });
    }

    // Make server-side request to Vercel API
    const response = await fetch('https://api.vercel.com/v2/user', {
      headers: {
        Authorization: `Bearer ${vercelToken}`,
        'User-Agent': 'bolt.diy-app',
      },
    });

    if (!response.ok) {
      if (response.status === 401) {
        return Response.json({ error: 'Invalid Vercel token' }, { status: 401 });
      }

      throw new Error(`Vercel API error: ${response.status}`);
    }

    const userData = (await response.json()) as {
      user: {
        id: string;
        name: string | null;
        email: string;
        avatar: string | null;
        username: string;
      };
    };

    return Response.json({
      id: userData.user.id,
      name: userData.user.name,
      email: userData.user.email,
      avatar: userData.user.avatar,
      username: userData.user.username,
    });
  } catch (error) {
    console.error('Error fetching Vercel user:', error);
    return Response.json(
      {
        error: 'Failed to fetch Vercel user information',
        details: error instanceof Error ? error.message : String(error),
      },
      { status: 500 },
    );
  }
}

export const loader = withAuthenticatedApi(vercelUserLoader, {
  rateLimit: true,
  allowedMethods: ['GET'],
  authSource: 'cookie',
});

async function vercelUserAction({ request }: { request: Request }) {
  try {
    let parsedAction: z.infer<typeof vercelUserActionSchema>;

    const contentType = request.headers.get('Content-Type') || '';

    if (contentType.includes('application/json')) {
      const parsedBody = await readValidatedJsonBody(request, vercelUserActionSchema, {
        invalidMessage: 'Invalid Vercel action request',
      });

      if (!parsedBody.ok) {
        return parsedBody.response;
      }

      parsedAction = parsedBody.data;
    } else {
      const formData = await request.formData();

      const parsedForm = vercelUserActionSchema.safeParse({
        action: formData.get('action'),
        token: formData.get('token') ?? undefined,
      });

      if (!parsedForm.success) {
        return Response.json(
          { error: 'Invalid action', details: parsedForm.error.issues[0]?.message },
          { status: 400 },
        );
      }

      parsedAction = parsedForm.data;
    }

    const { action, token: explicitToken } = parsedAction;
    const vercelToken = resolveCallerVercelToken(request, explicitToken);

    if (!vercelToken) {
      return Response.json({ error: 'Vercel token not found' }, { status: 401 });
    }

    if (action === 'get_projects') {
      // Fetch user projects
      const response = await fetch('https://api.vercel.com/v13/projects', {
        headers: {
          Authorization: `Bearer ${vercelToken}`,
          'User-Agent': 'bolt.diy-app',
        },
      });

      if (!response.ok) {
        throw new Error(`Vercel API error: ${response.status}`);
      }

      const data = (await response.json()) as {
        projects: Array<{
          id: string;
          name: string;
          framework: string | null;
          public: boolean;
          createdAt: string;
          updatedAt: string;
        }>;
      };

      return Response.json({
        projects: data.projects.map((project) => ({
          id: project.id,
          name: project.name,
          framework: project.framework,
          public: project.public,
          createdAt: project.createdAt,
          updatedAt: project.updatedAt,
        })),
        totalProjects: data.projects.length,
      });
    }

    return Response.json({ error: 'Invalid action' }, { status: 400 });
  } catch (error) {
    console.error('Error in Vercel user action:', error);
    return Response.json(
      {
        error: 'Failed to process Vercel request',
        details: error instanceof Error ? error.message : String(error),
      },
      { status: 500 },
    );
  }
}

export const action = withAuthenticatedApi(vercelUserAction, {
  rateLimit: true,
  allowedMethods: ['POST'],
  authSource: 'cookie',
});
