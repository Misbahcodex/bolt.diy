import type { LoaderFunctionArgs } from 'react-router';
import { requireAuthUser } from '~/lib/.server/auth/session';

export async function loader({ request, context, params }: LoaderFunctionArgs) {
  const { publicUser, headers } = await requireAuthUser(request, context, {
    loginPath: '/auth/login',
  });
  headers.set('Cache-Control', 'private, no-store');

  return Response.json({ id: params.id, user: publicUser }, { headers });
}

export default function ChatRoute() {
  return null;
}
