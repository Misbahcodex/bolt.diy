import { Link, type MetaFunction } from 'react-router';
import { PublicPageShell } from '~/components/landing/PublicPageShell';

export const meta: MetaFunction = () => [
  { title: 'Support | ORIX Studio' },
  { name: 'description', content: 'ORIX Studio help center, account recovery, and issue reporting.' },
];

export default function SupportPage() {
  return (
    <PublicPageShell
      badge="Help Center"
      title="ORIX Studio Support"
      subtitle="Self-service documentation, account recovery, and authenticated bug reporting."
    >
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Link
          to="/docs"
          className="rounded-xl border border-[var(--orix-landing-card-border)] bg-[var(--orix-landing-subsurface)] p-5 hover:border-[var(--orix-rich-teal)] transition-colors block"
        >
          <h2 className="font-semibold text-[var(--orix-landing-text-primary)] mb-1">Documentation</h2>
          <p className="text-xs text-[var(--orix-landing-text-muted)]">
            Read workspace guides, project import workflows, and credit ledger details.
          </p>
        </Link>

        <Link
          to="/support/bug-report"
          className="rounded-xl border border-[var(--orix-landing-card-border)] bg-[var(--orix-landing-subsurface)] p-5 hover:border-[var(--orix-rich-teal)] transition-colors block"
        >
          <h2 className="font-semibold text-[var(--orix-landing-text-primary)] mb-1">Submit a Bug Report</h2>
          <p className="text-xs text-[var(--orix-landing-text-muted)]">
            Report an application defect directly through ORIX Studio&apos;s authenticated issue handler.
          </p>
        </Link>

        <Link
          to="/auth/forgot-password"
          className="rounded-xl border border-[var(--orix-landing-card-border)] bg-[var(--orix-landing-subsurface)] p-5 hover:border-[var(--orix-rich-teal)] transition-colors block"
        >
          <h2 className="font-semibold text-[var(--orix-landing-text-primary)] mb-1">Password Recovery</h2>
          <p className="text-xs text-[var(--orix-landing-text-muted)]">
            Request a password reset email if you cannot sign in to your account.
          </p>
        </Link>

        <Link
          to="/account"
          className="rounded-xl border border-[var(--orix-landing-card-border)] bg-[var(--orix-landing-subsurface)] p-5 hover:border-[var(--orix-rich-teal)] transition-colors block"
        >
          <h2 className="font-semibold text-[var(--orix-landing-text-primary)] mb-1">Account &amp; Credits</h2>
          <p className="text-xs text-[var(--orix-landing-text-muted)]">
            Inspect session verification status, profile settings, and credit usage logs.
          </p>
        </Link>
      </div>

      <p className="text-xs text-[var(--orix-landing-text-muted)] pt-2">
        Direct support email channels are pending official organizational domain setup. Use the authenticated bug
        report tool above for technical issues.
      </p>
    </PublicPageShell>
  );
}
