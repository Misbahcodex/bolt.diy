import type { LoaderFunctionArgs } from 'react-router';
import { withAuthenticatedApi } from '~/lib/.server/auth/guard';
import { getApiKeysFromCookie } from '~/lib/api/cookies';

async function exportApiKeysLoader({ request }: LoaderFunctionArgs) {
  /*
   * Export only keys supplied by this browser session. Server environment keys
   * belong to the deployment owner and must never be exposed to anonymous users.
   */
  const cookieHeader = request.headers.get('Cookie');
  const apiKeysFromCookie = getApiKeysFromCookie(cookieHeader);

  return Response.json(apiKeysFromCookie, {
    headers: { 'Cache-Control': 'no-store' },
  });
}

export const loader = withAuthenticatedApi(exportApiKeysLoader, {
  allowedMethods: ['GET'],
  rateLimit: false,
});
