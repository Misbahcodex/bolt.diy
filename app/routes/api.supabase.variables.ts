import type { ActionFunctionArgs } from 'react-router';
import { z } from 'zod';
import { readValidatedJsonBody } from '~/lib/.server/api/proxy-helpers';
import { withAuthenticatedApi } from '~/lib/.server/auth/guard';

const supabaseVariablesBodySchema = z.object({
  projectId: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]+$/i, 'Invalid project ID format'),
  token: z.string().trim().min(1).max(4096),
});

async function supabaseVariablesAction({ request }: ActionFunctionArgs) {
  const parsed = await readValidatedJsonBody(request, supabaseVariablesBodySchema, {
    invalidMessage: 'Invalid project ID format',
  });

  if (!parsed.ok) {
    return parsed.response;
  }

  try {
    const { projectId, token } = parsed.data;

    const response = await fetch(`https://api.supabase.com/v1/projects/${encodeURIComponent(projectId)}/api-keys`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    });

    if (!response.ok) {
      return Response.json({ error: `Failed to fetch API keys: ${response.statusText}` }, { status: response.status });
    }

    const apiKeys = await response.json();

    return Response.json({ apiKeys });
  } catch (error) {
    console.error('Error fetching project API keys:', error);
    return Response.json({ error: 'Failed to fetch project API keys' }, { status: 500 });
  }
}

export const action = withAuthenticatedApi(supabaseVariablesAction, {
  allowedMethods: ['POST'],
  authSource: 'cookie',
  rateLimit: false,
});
