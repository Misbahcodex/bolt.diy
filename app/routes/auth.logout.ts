import { redirect } from 'react-router';
import { assertSameOriginCsrf } from '~/lib/.server/auth/guard';
import { sanitizeRedirectPath, signOutUser } from '~/lib/.server/auth/session';
import { SupabaseConfigError } from '~/lib/auth/env';
import { withSecurity } from '~/lib/security';

async function extractRedirectTarget(request: Request): Promise<string | null> {
  const url = new URL(request.url);
  const queryTarget = url.searchParams.get('redirectTo');

  if (queryTarget) {
    return queryTarget;
  }

  const contentType = request.headers.get('content-type')?.toLowerCase() ?? '';

  try {
    if (contentType.includes('application/json')) {
      const body = (await request.clone().json()) as { redirectTo?: unknown } | null;
      return typeof body?.redirectTo === 'string' ? body.redirectTo : null;
    }

    if (contentType.includes('application/x-www-form-urlencoded') || contentType.includes('multipart/form-data')) {
      const formData = await request.clone().formData();
      const raw = formData.get('redirectTo');
      return typeof raw === 'string' ? raw : null;
    }
  } catch {
    return null;
  }

  return null;
}

function wantsJsonResponse(request: Request): boolean {
  const accept = request.headers.get('accept')?.toLowerCase() ?? '';
  const contentType = request.headers.get('content-type')?.toLowerCase() ?? '';
  return accept.includes('application/json') || contentType.includes('application/json');
}

/**
 * Logout action (`POST /auth/logout`).
 *
 * SECURITY:
 * - POST-only to prevent Login/Logout CSRF via GET/image/prefetch navigation.
 * - Protected by `withSecurity` (Origin validation) + `assertSameOriginCsrf` (`Sec-Fetch-Site`).
 * - Calls `supabase.auth.signOut()` and explicitly expires all `sb-*-auth-token*` cookies.
 * - Sanitizes `redirectTo` to prevent open-redirect attacks.
 */
export const loader = withSecurity(
  async () => new Response('Method not allowed', { status: 405 }),
  {
    allowedMethods: ['POST'],
    rateLimit: false,
  },
);

export const action = withSecurity(
  async ({ request, context }) => {
    assertSameOriginCsrf(request);

    const rawRedirect = await extractRedirectTarget(request);
    const safeRedirectTo = sanitizeRedirectPath(rawRedirect, '/');

    try {
      const { headers } = await signOutUser(request, context);

      if (wantsJsonResponse(request)) {
        return Response.json(
          {
            ok: true,
            redirectTo: safeRedirectTo,
          },
          {
            status: 200,
            headers,
          },
        );
      }

      return redirect(safeRedirectTo, { headers });
    } catch (error) {
      if (error instanceof SupabaseConfigError) {
        console.error('Logout configuration error:', error.message);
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
  },
  {
    allowedMethods: ['POST'],
    rateLimit: false,
  },
);
