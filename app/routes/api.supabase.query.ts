import type { ActionFunctionArgs } from 'react-router';
import { z } from 'zod';
import { readValidatedJsonBody } from '~/lib/.server/api/proxy-helpers';
import { withAuthenticatedApi } from '~/lib/.server/auth/guard';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('api.supabase.query');

const supabaseQueryBodySchema = z.object({
  projectId: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]+$/i, 'Invalid project ID format'),
  query: z
    .string()
    .min(1)
    .max(256 * 1024),
});

async function supabaseQueryAction({ request }: ActionFunctionArgs) {
  if (request.method !== 'POST') {
    return new Response('Method not allowed', { status: 405 });
  }

  const parsed = await readValidatedJsonBody(request, supabaseQueryBodySchema, {
    invalidMessage: 'Invalid query request',
  });

  if (!parsed.ok) {
    return parsed.response;
  }

  const authHeader = request.headers.get('Authorization');

  if (!authHeader) {
    return new Response('No authorization token provided', { status: 401 });
  }

  try {
    const { projectId, query } = parsed.data;

    logger.debug('Executing query:', { projectId, queryLength: query.length });

    const response = await fetch(
      `https://api.supabase.com/v1/projects/${encodeURIComponent(projectId)}/database/query`,
      {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ query }),
      },
    );

    if (!response.ok) {
      const errorText = await response.text();

      let errorData;

      try {
        errorData = JSON.parse(errorText);
      } catch (e) {
        console.log(e);
        errorData = { message: errorText };
      }

      logger.error(
        'Supabase API error:',
        JSON.stringify({
          status: response.status,
          statusText: response.statusText,
          error: errorData,
        }),
      );

      return new Response(
        JSON.stringify({
          error: {
            status: response.status,
            statusText: response.statusText,
            message: errorData.message || errorData.error || errorText,
            details: errorData,
          },
        }),
        {
          status: response.status,
          headers: {
            'Content-Type': 'application/json',
          },
        },
      );
    }

    const result = await response.json();

    return new Response(JSON.stringify(result), {
      headers: {
        'Content-Type': 'application/json',
      },
    });
  } catch (error) {
    logger.error('Query execution error:', error);
    return new Response(
      JSON.stringify({
        error: {
          message: 'Query execution failed',
        },
      }),
      {
        status: 500,
        headers: {
          'Content-Type': 'application/json',
        },
      },
    );
  }
}

export const action = withAuthenticatedApi(supabaseQueryAction, {
  allowedMethods: ['POST'],
  authSource: 'cookie',
  rateLimit: false,
});
