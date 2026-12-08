import type { LoaderFunctionArgs, MetaFunction } from 'react-router';
import { requireAuthUser } from '~/lib/.server/auth/session';
import { ClientOnly } from 'remix-utils/client-only';
import { BaseChat } from '~/components/chat/BaseChat';
import { GitUrlImport } from '~/components/git/GitUrlImport.client';
import { Header } from '~/components/header/Header';
import BackgroundRays from '~/components/ui/BackgroundRays';

import { BRANDING } from '~/config/branding';

export const meta: MetaFunction = () => {
  return [
    { title: `Import Repository | ${BRANDING.name}` },
    { name: 'description', content: `Import and build repositories with ${BRANDING.name}` },
  ];
};

export async function loader({ request, context, params }: LoaderFunctionArgs) {
  const { publicUser, headers } = await requireAuthUser(request, context, {
    loginPath: '/auth/login',
  });
  headers.set('Cache-Control', 'private, no-store');

  return Response.json({ url: params.url, user: publicUser }, { headers });
}

export default function Index() {
  return (
    <div className="flex flex-col h-full w-full bg-bolt-elements-background-depth-1">
      <BackgroundRays />
      <Header />
      <ClientOnly fallback={<BaseChat />}>{() => <GitUrlImport />}</ClientOnly>
    </div>
  );
}
