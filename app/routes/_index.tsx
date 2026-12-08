import type { LoaderFunctionArgs, MetaFunction } from 'react-router';
import { ClientOnly } from 'remix-utils/client-only';
import { BaseChat } from '~/components/chat/BaseChat';
import { Chat } from '~/components/chat/Chat.client';
import { FirstRunOnboarding } from '~/components/onboarding/FirstRunOnboarding';
import { requireAuthUser } from '~/lib/.server/auth/session';

import { BRANDING } from '~/config/branding';

export const meta: MetaFunction = () => {
  return [
    { title: BRANDING.name },
    { name: 'description', content: BRANDING.description },
  ];
};

export async function loader({ request, context }: LoaderFunctionArgs) {
  const { publicUser, headers } = await requireAuthUser(request, context, {
    loginPath: '/auth/login',
  });
  headers.set('Cache-Control', 'private, no-store');

  return Response.json({ user: publicUser }, { headers });
}

/**
 * Landing page component for Bolt
 * Note: Settings functionality should ONLY be accessed through the sidebar menu.
 * Do not add settings button/panel to this landing page as it was intentionally removed
 * to keep the UI clean and consistent with the design system.
 */
export default function Index() {
  return (
    <div className="flex flex-col h-full w-full bg-[var(--orix-bg-canvas)] overflow-hidden">
      <ClientOnly fallback={<BaseChat />}>{() => <Chat />}</ClientOnly>
      <FirstRunOnboarding />
    </div>
  );
}
