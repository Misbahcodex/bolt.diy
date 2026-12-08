import { withAuthenticatedApi, type AuthenticatedRouteArgs } from '~/lib/.server/auth/guard';
import { toApiErrorResponse } from '~/lib/.server/api/errors';
import { listUserProjects } from '~/lib/.server/persistence/projects';

async function projectsListLoader({ auth, context }: AuthenticatedRouteArgs) {
  try {
    const result = await listUserProjects(auth.user.id, context);
    return Response.json(result, {
      status: 200,
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (error) {
    return toApiErrorResponse(error);
  }
}

export const loader = withAuthenticatedApi(projectsListLoader, {
  allowedMethods: ['GET'],
  rateLimit: false,
});
