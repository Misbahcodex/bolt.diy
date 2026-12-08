import { Link, type MetaFunction } from 'react-router';
import { PublicPageShell } from '~/components/landing/PublicPageShell';

export const meta: MetaFunction = () => [
  { title: 'Documentation | ORIX Studio' },
  { name: 'description', content: 'ORIX Studio architecture, workspace manual, authentication, and persistence guide.' },
];

export default function DocsPage() {
  return (
    <PublicPageShell
      badge="Documentation"
      title="ORIX Studio Manual"
      subtitle="Learn how authentication, the AI workspace, credit metering, and cloud project persistence work together."
    >
      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-[var(--orix-landing-text-primary)]">1. Getting Started</h2>
        <p>
          Create an account on <Link to="/auth/signup" className="text-[var(--orix-rich-teal)] underline">Sign Up</Link> or
          sign in at <Link to="/auth/login" className="text-[var(--orix-rich-teal)] underline">Sign In</Link>. Authenticated
          visitors open directly into <Link to="/studio" className="text-[var(--orix-rich-teal)] underline">/studio</Link>.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-[var(--orix-landing-text-primary)]">2. Prompt Composer &amp; Project Imports</h2>
        <p>
          From the ORIX empty state, describe your app directly in the composer or click the <strong>+</strong> menu to
          upload images/files, import a local folder, import a ZIP archive, or clone a public Git repository.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-[var(--orix-landing-text-primary)]">3. Managed AI &amp; Credits</h2>
        <p>
          ORIX Studio routes prompts through a server-managed AI Gateway with automatic health failover and atomic credit
          reservation/settlement. View your live credit balance, transactions, and AI usage on{' '}
          <Link to="/account" className="text-[var(--orix-rich-teal)] underline">Account &amp; Credits</Link>.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-[var(--orix-landing-text-primary)]">4. Cloud Sync &amp; Offline Cache</h2>
        <p>
          Completed builds sync conversations and binary-safe ZIP workspace snapshots to authenticated cloud storage,
          while keeping browser IndexedDB as an instant local cache. Opening a project URL on another signed-in device
          restores messages and files automatically when cloud persistence is configured.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-[var(--orix-landing-text-primary)]">5. Need Help?</h2>
        <p>
          Visit <Link to="/support" className="text-[var(--orix-rich-teal)] underline">Support</Link> or submit an
          authenticated issue report via{' '}
          <Link to="/support/bug-report" className="text-[var(--orix-rich-teal)] underline">Report a Bug</Link>.
        </p>
      </section>
    </PublicPageShell>
  );
}
