import { z } from 'zod';
import { extractBearerToken, readValidatedJsonBody } from '~/lib/.server/api/proxy-helpers';
import { withAuthenticatedApi } from '~/lib/.server/auth/guard';
import { getApiKeysFromCookie } from '~/lib/api/cookies';

const netlifyUserActionSchema = z.object({
  action: z.enum(['get_sites']),
  token: z.string().trim().min(1).optional(),
});

function resolveCallerNetlifyToken(request: Request, explicitToken?: string): string | undefined {
  const cookieHeader = request.headers.get('Cookie');
  const apiKeys = getApiKeysFromCookie(cookieHeader);

  return explicitToken || extractBearerToken(request) || apiKeys.NETLIFY_API_KEY;
}

async function netlifyUserLoader({ request }: { request: Request }) {
  try {
    const netlifyToken = resolveCallerNetlifyToken(request);

    if (!netlifyToken) {
      return Response.json({ error: 'Netlify token not found' }, { status: 401 });
    }

    // Make server-side request to Netlify API
    const response = await fetch('https://api.netlify.com/api/v1/user', {
      headers: {
        Authorization: `Bearer ${netlifyToken}`,
        'User-Agent': 'bolt.diy-app',
      },
    });

    if (!response.ok) {
      if (response.status === 401) {
        return Response.json({ error: 'Invalid Netlify token' }, { status: 401 });
      }

      throw new Error(`Netlify API error: ${response.status}`);
    }

    const userData = (await response.json()) as {
      id: string;
      name: string | null;
      email: string;
      avatar_url: string | null;
      full_name: string | null;
    };

    return Response.json({
      id: userData.id,
      name: userData.name,
      email: userData.email,
      avatar_url: userData.avatar_url,
      full_name: userData.full_name,
    });
  } catch (error) {
    console.error('Error fetching Netlify user:', error);
    return Response.json(
      {
        error: 'Failed to fetch Netlify user information',
        details: error instanceof Error ? error.message : String(error),
      },
      { status: 500 },
    );
  }
}

export const loader = withAuthenticatedApi(netlifyUserLoader, {
  rateLimit: true,
  allowedMethods: ['GET'],
  authSource: 'cookie',
});

async function netlifyUserAction({ request }: { request: Request }) {
  try {
    let parsedAction: z.infer<typeof netlifyUserActionSchema>;

    const contentType = request.headers.get('Content-Type') || '';

    if (contentType.includes('application/json')) {
      const parsedBody = await readValidatedJsonBody(request, netlifyUserActionSchema, {
        invalidMessage: 'Invalid Netlify action request',
      });

      if (!parsedBody.ok) {
        return parsedBody.response;
      }

      parsedAction = parsedBody.data;
    } else {
      const formData = await request.formData();

      const parsedForm = netlifyUserActionSchema.safeParse({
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
    const netlifyToken = resolveCallerNetlifyToken(request, explicitToken);

    if (!netlifyToken) {
      return Response.json({ error: 'Netlify token not found' }, { status: 401 });
    }

    if (action === 'get_sites') {
      // Fetch user sites
      const response = await fetch('https://api.netlify.com/api/v1/sites', {
        headers: {
          Authorization: `Bearer ${netlifyToken}`,
          'Content-Type': 'application/json',
          'User-Agent': 'bolt.diy-app',
        },
      });

      if (!response.ok) {
        throw new Error(`Netlify API error: ${response.status}`);
      }

      const sites = (await response.json()) as Array<{
        id: string;
        name: string;
        url: string;
        admin_url: string;
        build_settings: any;
        created_at: string;
        updated_at: string;
      }>;

      return Response.json({
        sites: sites.map((site) => ({
          id: site.id,
          name: site.name,
          url: site.url,
          admin_url: site.admin_url,
          build_settings: site.build_settings,
          created_at: site.created_at,
          updated_at: site.updated_at,
        })),
        totalSites: sites.length,
      });
    }

    return Response.json({ error: 'Invalid action' }, { status: 400 });
  } catch (error) {
    console.error('Error in Netlify user action:', error);
    return Response.json(
      {
        error: 'Failed to process Netlify request',
        details: error instanceof Error ? error.message : String(error),
      },
      { status: 500 },
    );
  }
}

export const action = withAuthenticatedApi(netlifyUserAction, {
  rateLimit: true,
  allowedMethods: ['POST'],
  authSource: 'cookie',
});
