import type { LoaderFunctionArgs, MetaFunction } from 'react-router';
import { requireAuthUser } from '~/lib/.server/auth/session';

export async function loader({ request, context }: LoaderFunctionArgs) {
  const { publicUser, headers } = await requireAuthUser(request, context, {
    loginPath: '/auth/login',
  });
  headers.set('Cache-Control', 'private, no-store');

  return Response.json({ user: publicUser }, { headers });
}
import { ClientOnly } from 'remix-utils/client-only';
import { StarterTemplateImport } from '~/components/chat/StarterTemplateImport.client';
import { Header } from '~/components/header/Header';
import BackgroundRays from '~/components/ui/BackgroundRays';
import { LoadingOverlay } from '~/components/ui/LoadingOverlay';

import { BRANDING } from '~/config/branding';

export const meta: MetaFunction = () => [{ title: `Start a Blank Project | ${BRANDING.name}` }];

export default function Starter() {
  return (
    <div className="flex flex-col h-full w-full bg-bolt-elements-background-depth-1">
      <BackgroundRays />
      <Header />
      <ClientOnly fallback={<LoadingOverlay message="Loading starter template..." />}>
        {() => <StarterTemplateImport />}
      </ClientOnly>
    </div>
  );
}
