import { useState } from 'react';
import {
  Form,
  Link,
  useActionData,
  useLoaderData,
  useNavigation,
  type ActionFunctionArgs,
  type LoaderFunctionArgs,
  type MetaFunction,
} from 'react-router';
import { AuthLayout } from '~/components/auth/AuthLayout';
import { Button } from '~/components/ui/Button';
import { assertSameOriginCsrf } from '~/lib/.server/auth/guard';
import { requireAuthUser } from '~/lib/.server/auth/session';
import { getCreditSummaryForUser, type UserCreditsPayload } from '~/lib/.server/billing';
import {
  getUserProfile,
  updateProfileSchema,
  updateUserProfile,
  type UserProfileRecord,
} from '~/lib/.server/persistence/profile';
import type { PublicAuthUser } from '~/lib/auth/types';

export const meta: MetaFunction = () => [
  { title: 'Account & Credits | ORIX Studio' },
  { name: 'description', content: 'Manage your authenticated ORIX Studio profile, credits, and usage history.' },
];

export interface AccountLoaderData {
  user: PublicAuthUser;
  credits: UserCreditsPayload;
  profile: {
    configured: boolean;
    record: UserProfileRecord | null;
  };
}

export interface AccountActionData {
  profileSaved?: boolean;
  profileError?: string;
  updatedProfile?: UserProfileRecord | null;
}

export async function loader({ request, context }: LoaderFunctionArgs) {
  const { publicUser, headers } = await requireAuthUser(request, context, {
    loginPath: '/auth/login',
  });
  headers.set('Cache-Control', 'private, no-store');

  const [credits, profileRes] = await Promise.all([
    getCreditSummaryForUser(publicUser.id, context),
    getUserProfile(publicUser.id, context).catch(() => ({ configured: false, profile: null })),
  ]);

  return Response.json(
    {
      user: publicUser,
      credits,
      profile: {
        configured: profileRes.configured,
        record: profileRes.profile,
      },
    } satisfies AccountLoaderData,
    { headers },
  );
}

export async function action({ request, context }: ActionFunctionArgs) {
  assertSameOriginCsrf(request);

  const { publicUser, headers } = await requireAuthUser(request, context, {
    loginPath: '/auth/login',
  });
  headers.set('Cache-Control', 'private, no-store');

  const formData = await request.formData();
  const fullName = String(formData.get('fullName') ?? '').trim();
  const country = String(formData.get('country') ?? '').trim();

  const parsed = updateProfileSchema.safeParse({ fullName, country });

  if (!parsed.success) {
    return Response.json(
      { profileError: parsed.error.issues[0]?.message || 'Invalid profile input.' } satisfies AccountActionData,
      { status: 400, headers },
    );
  }

  try {
    const updated = await updateUserProfile(publicUser.id, parsed.data, context);
    return Response.json({ profileSaved: true, updatedProfile: updated.profile } satisfies AccountActionData, {
      status: 200,
      headers,
    });
  } catch (error) {
    return Response.json(
      {
        profileError: error instanceof Error ? error.message : 'Unable to save profile changes.',
      } satisfies AccountActionData,
      { status: 500, headers },
    );
  }
}

export default function AccountPage() {
  const { user, credits, profile } = useLoaderData<Partial<AccountLoaderData> & { user: PublicAuthUser }>();
  const actionData = useActionData<AccountActionData>();
  const navigation = useNavigation();
  const isSigningOut = navigation.state === 'submitting' && navigation.formAction === '/auth/logout';
  const isSavingProfile = navigation.state === 'submitting' && navigation.formAction !== '/auth/logout';

  const activeProfile = actionData?.updatedProfile ?? profile?.record ?? null;
  const [fullName, setFullName] = useState(activeProfile?.fullName ?? user.fullName ?? '');
  const [country, setCountry] = useState(activeProfile?.country ?? '');

  const account = credits?.account ?? null;
  const transactions = credits?.transactions ?? [];
  const usageLogs = credits?.usageLogs ?? [];

  return (
    <AuthLayout
      title="Account"
      subtitle="Signed-in session, profile, and credit ledger verified with ORIX Studio."
      error={actionData?.profileError}
      statusMessage={actionData?.profileSaved ? 'Profile updated and saved to your account.' : undefined}
    >
      <dl className="space-y-3 rounded-[var(--orix-radius-panel)] border border-[var(--orix-border)] bg-[var(--orix-bg)] p-4 text-sm">
        <div className="flex items-center justify-between gap-4">
          <dt className="text-[var(--orix-text-muted)]">Email</dt>
          <dd className="truncate font-medium text-[var(--orix-text)]">{user.email ?? '—'}</dd>
        </div>
        <div className="flex items-center justify-between gap-4">
          <dt className="text-[var(--orix-text-muted)]">Plan tier</dt>
          <dd className="font-medium capitalize text-[var(--orix-accent)]">{activeProfile?.planTier ?? 'free'}</dd>
        </div>
        <div className="flex items-center justify-between gap-4">
          <dt className="text-[var(--orix-text-muted)]">Verification</dt>
          <dd className="font-medium text-[var(--orix-text)]">
            {user.emailConfirmedAt ? 'Verified' : 'Pending verification'}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-4">
          <dt className="text-[var(--orix-text-muted)]">User ID</dt>
          <dd className="truncate font-mono text-xs text-[var(--orix-text)]">{user.id}</dd>
        </div>
      </dl>

      {profile?.configured && (
        <Form
          method="post"
          className="mt-4 rounded-[var(--orix-radius-panel)] border border-[var(--orix-border)] bg-[var(--orix-bg)] p-4 space-y-3 text-sm"
        >
          <h2 className="text-xs font-semibold text-[var(--orix-text-muted)]">Profile details</h2>
          <div>
            <label htmlFor="account-fullName" className="block text-xs text-[var(--orix-text-muted)] mb-1">
              Full name
            </label>
            <input
              id="account-fullName"
              name="fullName"
              type="text"
              maxLength={120}
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Your full name"
              className="w-full h-10 rounded-[var(--orix-radius-control)] border border-[var(--orix-border)] bg-[var(--orix-panel)] px-3 text-sm text-[var(--orix-text)] placeholder:text-[var(--orix-text-muted)] focus:outline-none focus:border-[var(--orix-accent)]"
            />
          </div>
          <div>
            <label htmlFor="account-country" className="block text-xs text-[var(--orix-text-muted)] mb-1">
              Country (ISO 2-letter code, optional)
            </label>
            <input
              id="account-country"
              name="country"
              type="text"
              maxLength={2}
              value={country}
              onChange={(e) => setCountry(e.target.value.toUpperCase())}
              placeholder="US"
              className="w-full h-10 rounded-[var(--orix-radius-control)] border border-[var(--orix-border)] bg-[var(--orix-panel)] px-3 text-sm text-[var(--orix-text)] placeholder:text-[var(--orix-text-muted)] focus:outline-none focus:border-[var(--orix-accent)]"
            />
          </div>
          <Button
            type="submit"
            disabled={isSavingProfile}
            className="h-9 w-full rounded-[var(--orix-radius-control)] border border-[var(--orix-border)] !bg-[var(--orix-raised)] text-xs font-medium !text-[var(--orix-text)] hover:!border-[var(--orix-accent)]"
          >
            {isSavingProfile ? 'Saving profile…' : 'Save profile'}
          </Button>
        </Form>
      )}

      <section className="mt-4 rounded-[var(--orix-radius-panel)] border border-[var(--orix-border)] bg-[var(--orix-bg)] p-4 text-sm">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-xs font-semibold text-[var(--orix-text-muted)]">Credit balance</h2>
          <span className="text-xs text-[var(--orix-text-muted)]">
            {credits?.configured ? 'Live ledger' : 'Ledger not configured'}
          </span>
        </div>

        {credits?.configured && account ? (
          <>
            <dl className="space-y-2">
              <div className="flex items-center justify-between gap-4">
                <dt className="text-[var(--orix-text-muted)]">Available</dt>
                <dd className="font-mono font-semibold text-[var(--orix-accent)]">
                  {account.balance.toFixed(4)} credits
                </dd>
              </div>
              <div className="flex items-center justify-between gap-4">
                <dt className="text-[var(--orix-text-muted)]">Reserved</dt>
                <dd className="font-mono text-[var(--orix-text)]">{account.reservedBalance.toFixed(4)} credits</dd>
              </div>
              <div className="flex items-center justify-between gap-4">
                <dt className="text-[var(--orix-text-muted)]">Lifetime spent</dt>
                <dd className="font-mono text-[var(--orix-text-muted)]">{account.lifetimeSpent.toFixed(4)} credits</dd>
              </div>
            </dl>

            {transactions.length > 0 && (
              <div className="mt-4 pt-3 border-t border-[var(--orix-border)]">
                <h3 className="text-xs font-semibold text-[var(--orix-text-muted)] mb-2">Recent transactions</h3>
                <ul className="space-y-1.5 max-h-36 overflow-y-auto text-xs">
                  {transactions.slice(0, 5).map((tx) => (
                    <li key={tx.id} className="flex items-center justify-between gap-2 text-[var(--orix-text-muted)]">
                      <span className="truncate">{tx.description || tx.transactionType}</span>
                      <span
                        className={
                          tx.amount >= 0 ? 'text-[var(--orix-success)] font-mono' : 'text-[var(--orix-text)] font-mono'
                        }
                      >
                        {tx.amount >= 0 ? `+${tx.amount.toFixed(4)}` : tx.amount.toFixed(4)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {usageLogs.length > 0 && (
              <div className="mt-4 pt-3 border-t border-[var(--orix-border)]">
                <h3 className="text-xs font-semibold text-[var(--orix-text-muted)] mb-2">Recent AI usage</h3>
                <ul className="space-y-1.5 max-h-36 overflow-y-auto text-xs">
                  {usageLogs.slice(0, 5).map((entry) => (
                    <li
                      key={entry.id}
                      className="flex items-center justify-between gap-2 text-[var(--orix-text-muted)]"
                    >
                      <span className="truncate">
                        {entry.endpoint} · {entry.totalTokens.toLocaleString()} tok
                      </span>
                      <span className="font-mono text-[var(--orix-text)]">-{entry.creditsCharged.toFixed(4)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        ) : (
          <p className="text-xs text-[var(--orix-text-muted)] leading-relaxed">
            {credits?.configured
              ? 'No credit account record exists yet for this user.'
              : 'Live credit balances and usage history appear once Supabase service-role credentials are configured.'}
          </p>
        )}
      </section>

      <div className="mt-6 space-y-3">
        <Link
          to="/studio"
          className="inline-flex h-11 w-full items-center justify-center rounded-[var(--orix-radius-control)] bg-[var(--orix-accent)] px-4 text-sm font-medium text-[var(--orix-on-accent)] hover:bg-[var(--orix-accent-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--orix-accent)]"
        >
          Open Workspace
        </Link>

        <Form method="post" action="/auth/logout">
          <input type="hidden" name="redirectTo" value="/" />
          <Button
            type="submit"
            disabled={isSigningOut}
            className="h-11 w-full rounded-[var(--orix-radius-control)] border border-[var(--orix-border)] !bg-[var(--orix-raised)] text-sm font-medium !text-[var(--orix-text)] hover:!border-[var(--orix-accent)] focus-visible:ring-2 focus-visible:ring-[var(--orix-accent)] disabled:opacity-60"
          >
            {isSigningOut ? 'Signing out…' : 'Sign out'}
          </Button>
        </Form>
      </div>
    </AuthLayout>
  );
}
