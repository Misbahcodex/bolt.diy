import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import type { AuthenticatedContext } from './session';
import { requireApiAuth } from './session';
import { consumeEndpointRateLimit } from '~/lib/.server/rate-limit';
import { mergeAuthHeaders } from '~/lib/.server/supabase/cookies';
import { SupabaseConfigError } from '~/lib/auth/env';
import { createSecurityHeaders, withSecurity } from '~/lib/security';

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export type AuthenticatedRouteArgs = (ActionFunctionArgs | LoaderFunctionArgs) & {
  auth: AuthenticatedContext;
};

export interface CsrfValidationOptions {
  /** Rejects browser `Sec-Fetch-Site: cross-site` requests on mutations. */
  enforceCsrf?: boolean;
}

/**
 * Enforces basic browser Fetch Metadata & Origin CSRF protection on state-changing requests.
 * Rejects `Sec-Fetch-Site: cross-site` and cross-origin `Origin` headers cleanly.
 */
export function assertSameOriginCsrf(request: Request): void {
  if (!STATE_CHANGING_METHODS.has(request.method.toUpperCase())) {
    return;
  }

  const fetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase();

  if (fetchSite === 'cross-site') {
    throw Response.json(
      {
        error: 'Forbidden: Cross-site state-changing request rejected.',
        code: 'CSRF_REJECTED',
      },
      {
        status: 403,
        headers: { 'Cache-Control': 'no-store' },
      },
    );
  }

  const originHeader = request.headers.get('origin')?.trim();

  if (originHeader) {
    let parsedOrigin: string | null = null;

    try {
      parsedOrigin = originHeader === 'null' ? null : new URL(originHeader).origin;
    } catch {
      parsedOrigin = null;
    }

    const requestOrigin = new URL(request.url).origin;

    const configuredAppUrl =
      typeof process !== 'undefined' && process.env?.VITE_PUBLIC_APP_URL ? process.env.VITE_PUBLIC_APP_URL : undefined;

    let configuredOrigin: string | undefined;

    if (configuredAppUrl) {
      try {
        configuredOrigin = new URL(configuredAppUrl).origin;
      } catch {
        configuredOrigin = undefined;
      }
    }

    if (!parsedOrigin || (parsedOrigin !== requestOrigin && parsedOrigin !== configuredOrigin)) {
      throw Response.json(
        {
          error: 'Forbidden: Origin mismatch on state-changing request.',
          code: 'CSRF_ORIGIN_MISMATCH',
        },
        {
          status: 403,
          headers: { 'Cache-Control': 'no-store' },
        },
      );
    }
  }
}

/**
 * Wraps a React Router API loader/action with:
 * 1. `withSecurity` (Origin/CORS allowlist, method checks, security headers)
 * 2. CSRF Fetch Metadata validation for state-changing methods
 * 3. Server-verified Supabase Auth (`requireApiAuth` via `supabase.auth.getUser()`)
 * 4. Multi-cookie `Set-Cookie` propagation for refreshed tokens
 */
export function withAuthenticatedApi(
  handler: (args: AuthenticatedRouteArgs) => Promise<Response>,
  options: {
    allowedMethods?: string[];
    rateLimit?: boolean;
    enforceCsrf?: boolean;
    authSource?: 'cookie' | 'cookie-or-bearer';
  } = {},
) {
  return withSecurity(
    async (args) => {
      if (options.enforceCsrf !== false) {
        assertSameOriginCsrf(args.request);
      }

      let auth: AuthenticatedContext;

      try {
        auth = await requireApiAuth(args.request, args.context, { authSource: options.authSource });
      } catch (error) {
        if (error instanceof SupabaseConfigError) {
          console.error('Authentication configuration error:', error.message);
          return Response.json(
            {
              error: error.message,
              code: 'SUPABASE_CONFIG_ERROR',
            },
            {
              status: 503,
              headers: { 'Cache-Control': 'no-store' },
            },
          );
        }

        throw error;
      }

      if (options.rateLimit !== false) {
        const endpoint = new URL(args.request.url).pathname;

        const userRateLimit = await consumeEndpointRateLimit({
          key: `auth:user:${auth.user.id}:${endpoint}`,
          limit: 120,
          windowMs: 60 * 1000,
          context: args.context,
        });

        if (!userRateLimit.allowed) {
          const retryAfter = userRateLimit.resetTime
            ? Math.max(1, Math.ceil((userRateLimit.resetTime - Date.now()) / 1000))
            : 60;

          return new Response('Rate limit exceeded', {
            status: 429,
            headers: {
              ...createSecurityHeaders(args.request),
              'Retry-After': String(retryAfter),
              ...(userRateLimit.resetTime ? { 'X-RateLimit-Reset': String(userRateLimit.resetTime) } : {}),
            },
          });
        }
      }

      const response = await handler({ ...args, auth });
      const mergedHeaders = new Headers(response.headers);
      mergeAuthHeaders(mergedHeaders, auth.headers);

      if (!mergedHeaders.has('Cache-Control')) {
        mergedHeaders.set('Cache-Control', 'no-store');
      }

      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: mergedHeaders,
      });
    },
    {
      allowedMethods: options.allowedMethods,
      rateLimit: options.rateLimit,
      allowMissingIp: true,
    },
  );
}
