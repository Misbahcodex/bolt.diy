import { toApiErrorResponse } from '~/lib/.server/api/errors';
import { readJsonBody } from '~/lib/.server/api/read-body';
import { parseBody } from '~/lib/.server/api/schemas';
import { withAuthenticatedApi, type AuthenticatedRouteArgs } from '~/lib/.server/auth/guard';
import { syncProjectRequestSchema, syncUserProject } from '~/lib/.server/persistence/projects';

// Allow up to 64 MB JSON request envelope (covering 50 MB base64-encoded ZIP snapshots)
const MAX_SYNC_BODY_BYTES = 64 * 1024 * 1024;

async function syncProjectAction({ auth, context, request }: AuthenticatedRouteArgs) {
  try {
    const rawBody = await readJsonBody(request, { maxBytes: MAX_SYNC_BODY_BYTES });
    const parsed = parseBody(syncProjectRequestSchema, rawBody, 'projects.sync');
    const result = await syncUserProject(auth.user.id, parsed, context);

    return Response.json(result, {
      status: 200,
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (error) {
    return toApiErrorResponse(error);
  }
}

export const action = withAuthenticatedApi(syncProjectAction, {
  allowedMethods: ['POST'],
  rateLimit: false,
});
