import { ApiError, toApiErrorResponse } from '~/lib/.server/api/errors';
import { readJsonBody } from '~/lib/.server/api/read-body';
import { parseBody } from '~/lib/.server/api/schemas';
import { withAuthenticatedApi, type AuthenticatedRouteArgs } from '~/lib/.server/auth/guard';
import { getUserProfile, updateProfileSchema, updateUserProfile } from '~/lib/.server/persistence/profile';

const MAX_PROFILE_BODY_BYTES = 512 * 1024;

async function profileLoader({ auth, context }: AuthenticatedRouteArgs) {
  try {
    const result = await getUserProfile(auth.user.id, context);
    return Response.json(result, {
      status: 200,
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (error) {
    return toApiErrorResponse(error);
  }
}

async function profileAction({ auth, context, request }: AuthenticatedRouteArgs) {
  if (request.method !== 'PATCH' && request.method !== 'POST') {
    return toApiErrorResponse(new ApiError('Method not allowed', { status: 405, code: 'method_not_allowed' }));
  }

  try {
    const rawBody = await readJsonBody(request, { maxBytes: MAX_PROFILE_BODY_BYTES });
    const parsed = parseBody(updateProfileSchema, rawBody, 'profile');
    const result = await updateUserProfile(auth.user.id, parsed, context);

    return Response.json(result, {
      status: 200,
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (error) {
    return toApiErrorResponse(error);
  }
}

export const loader = withAuthenticatedApi(profileLoader, {
  allowedMethods: ['GET'],
  rateLimit: false,
});

export const action = withAuthenticatedApi(profileAction, {
  allowedMethods: ['PATCH', 'POST'],
  rateLimit: false,
});
