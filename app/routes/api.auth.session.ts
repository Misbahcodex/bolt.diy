import { withAuthenticatedApi } from '~/lib/.server/auth/guard';

/**
 * Protected session inspection endpoint (`GET /api/auth/session`).
 *
 * SECURITY:
 * - Enforces server-side verification via `supabase.auth.getUser()`.
 * - Returns HTTP 401 when unauthenticated or session is expired.
 * - Never trusts client-supplied user IDs; returns only verified `auth.publicUser`.
 * - Propagates any refreshed session `Set-Cookie` headers with `Cache-Control: no-store`.
 */
export const loader = withAuthenticatedApi(
  async ({ auth }) => {
    return Response.json(
      {
        authenticated: true,
        user: auth.publicUser,
      },
      {
        status: 200,
        headers: {
          'Cache-Control': 'no-store',
        },
      },
    );
  },
  {
    allowedMethods: ['GET'],
    rateLimit: false,
  },
);
