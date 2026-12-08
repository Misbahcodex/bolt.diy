import { withAuthenticatedApi, type AuthenticatedRouteArgs } from '~/lib/.server/auth/guard';
import { getCreditSummaryForUser } from '~/lib/.server/billing';

async function creditsLoader({ auth, context }: AuthenticatedRouteArgs) {
  const payload = await getCreditSummaryForUser(auth.user.id, context);

  return Response.json(payload, {
    status: 200,
    headers: {
      'Cache-Control': 'private, no-store',
    },
  });
}

export const loader = withAuthenticatedApi(creditsLoader, {
  allowedMethods: ['GET'],
  rateLimit: false,
});
