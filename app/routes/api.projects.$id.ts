import { ApiError, toApiErrorResponse } from '~/lib/.server/api/errors';
import { withAuthenticatedApi, type AuthenticatedRouteArgs } from '~/lib/.server/auth/guard';
import { deleteUserProject, loadUserProject } from '~/lib/.server/persistence/projects';

async function projectDetailLoader({ auth, context, params }: AuthenticatedRouteArgs) {
  const id = params.id?.trim();
  if (!id) {
    return toApiErrorResponse(new ApiError('Project ID is required.', { status: 400, code: 'invalid_request' }));
  }

  try {
    const result = await loadUserProject(auth.user.id, id, context);
    if (!result) {
      return toApiErrorResponse(new ApiError('Project not found.', { status: 404, code: 'not_found' }));
    }

    return Response.json(result, {
      status: 200,
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (error) {
    return toApiErrorResponse(error);
  }
}

async function projectDetailAction({ auth, context, params, request }: AuthenticatedRouteArgs) {
  if (request.method !== 'DELETE') {
    return Response.json({ error: 'Method not allowed' }, { status: 405 });
  }

  const id = params.id?.trim();
  if (!id) {
    return toApiErrorResponse(new ApiError('Project ID is required.', { status: 400, code: 'invalid_request' }));
  }

  try {
    const result = await deleteUserProject(auth.user.id, id, context);
    if (!result.deleted) {
      return toApiErrorResponse(new ApiError('Project not found.', { status: 404, code: 'not_found' }));
    }

    return Response.json(result, {
      status: 200,
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (error) {
    return toApiErrorResponse(error);
  }
}

export const loader = withAuthenticatedApi(projectDetailLoader, {
  allowedMethods: ['GET'],
  rateLimit: false,
});

export const action = withAuthenticatedApi(projectDetailAction, {
  allowedMethods: ['DELETE'],
  rateLimit: false,
});
