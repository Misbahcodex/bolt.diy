import type { ActionFunction } from 'react-router';
import { z } from 'zod';
import { extractBearerToken, readValidatedJsonBody } from '~/lib/.server/api/proxy-helpers';
import { withAuthenticatedApi } from '~/lib/.server/auth/guard';
import { getApiKeysFromCookie } from '~/lib/api/cookies';
import type { SupabaseProject } from '~/types/supabase';

const supabaseActionSchema = z.object({
  token: z.string().trim().min(1).max(4096).optional(),
});

function resolveCallerSupabaseToken(request: Request, explicitToken?: string): string | undefined {
  const apiKeys = getApiKeysFromCookie(request.headers.get('Cookie'));
  const candidates = [explicitToken, extractBearerToken(request), apiKeys?.SUPABASE_API_KEY];

  return candidates.find((value) => typeof value === 'string' && value.trim().length > 0)?.trim();
}

export const loader = withAuthenticatedApi(
  async ({ request }) => {
    const token = resolveCallerSupabaseToken(request);
    const headers = { 'Cache-Control': 'no-store' };

    if (!token) {
      return Response.json({ error: 'Supabase token not found' }, { status: 401, headers });
    }

    try {
      const response = await fetch('https://api.supabase.com/v1/projects', {
        headers: { Authorization: `Bearer ${token}` },
        signal: request.signal,
      });

      if (response.ok) {
        return new Response(null, { status: 204, headers });
      }

      if (response.status === 401 || response.status === 403) {
        return Response.json({ error: 'Invalid Supabase token' }, { status: 401, headers });
      }
    } catch {
      // Report upstream failures without including request or credential details.
    }

    return Response.json({ error: 'Unable to validate the Supabase token' }, { status: 502, headers });
  },
  { allowedMethods: ['GET'], authSource: 'cookie' },
);

export const action: ActionFunction = withAuthenticatedApi(
  async ({ request }) => {
    if (request.method !== 'POST') {
      return Response.json({ error: 'Method not allowed' }, { status: 405 });
    }

    const parsed = await readValidatedJsonBody(request, supabaseActionSchema, {
      invalidMessage: 'Invalid Supabase token request',
    });

    if (!parsed.ok) {
      return parsed.response;
    }

    const token = resolveCallerSupabaseToken(request, parsed.data.token);

    if (!token) {
      return Response.json({ error: 'Supabase token not found' }, { status: 401 });
    }

    try {
      const projectsResponse = await fetch('https://api.supabase.com/v1/projects', {
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
      });

      if (!projectsResponse.ok) {
        const errorText = await projectsResponse.text();
        console.error('Projects fetch failed:', errorText);

        return Response.json({ error: 'Failed to fetch projects' }, { status: 401 });
      }

      const projects = (await projectsResponse.json()) as SupabaseProject[];

      const uniqueProjectsMap = new Map<string, SupabaseProject>();

      for (const project of projects) {
        if (!uniqueProjectsMap.has(project.id)) {
          uniqueProjectsMap.set(project.id, project);
        }
      }

      const uniqueProjects = Array.from(uniqueProjectsMap.values());

      uniqueProjects.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

      return Response.json({
        user: { email: 'Connected', role: 'Admin' },
        stats: {
          projects: uniqueProjects,
          totalProjects: uniqueProjects.length,
        },
      });
    } catch (error) {
      console.error('Supabase API error:', error);
      return Response.json(
        {
          error: error instanceof Error ? error.message : 'Authentication failed',
        },
        { status: 401 },
      );
    }
  },
  { allowedMethods: ['POST'], authSource: 'cookie' },
);
