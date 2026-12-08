import type { MetaFunction } from 'react-router';
import { PublicPageShell } from '~/components/landing/PublicPageShell';

export const meta: MetaFunction = () => [
  { title: 'Terms of Service (Draft) | ORIX Studio' },
  { name: 'description', content: 'ORIX Studio draft terms of service pending legal review.' },
];

export default function TermsPage() {
  return (
    <PublicPageShell
      badge="Legal Notice — Pending Legal Review"
      title="Terms of Service"
      subtitle="Draft terms overview for ORIX Studio. Final legal entity name, governing law, and commercial terms require formal legal approval before public launch."
    >
      <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-xs text-[var(--orix-landing-text-primary)]">
        <strong>LEGAL REVIEW REQUIRED:</strong> Corporate entity identification, governing jurisdiction, arbitration/venue
        provisions, and commercial refund/SLA policies have not been finalized and must be reviewed by legal counsel.
      </div>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-[var(--orix-landing-text-primary)]">1. Account Eligibility &amp; Security</h2>
        <p>
          You are responsible for maintaining the confidentiality of your ORIX Studio credentials and third-party
          deployment tokens (such as GitHub, GitLab, Netlify, or Vercel personal access tokens if connected).
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-[var(--orix-landing-text-primary)]">2. AI Credits &amp; Usage Metering</h2>
        <p>
          AI generation requests reserve and settle usage credits against your authenticated account ledger based on
          server-verified token consumption. Unused reserved credits from cancelled or failed requests are returned to
          your account balance according to ledger settlement rules.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-[var(--orix-landing-text-primary)]">3. Generated Code &amp; Runtimes</h2>
        <p>
          You retain ownership of code you author or generate inside your workspace, subject to any underlying open-source
          licenses in project dependencies. Interactive browser previews use WebContainer runtime components and deploy
          connectors operate against your chosen third-party hosting providers.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-[var(--orix-landing-text-primary)]">4. Acceptable Use</h2>
        <p>
          You agree not to abuse free credit grants, bypass rate limits, attempt cross-tenant access, probe internal
          network endpoints, or use ORIX Studio for unlawful or malicious software distribution.
        </p>
      </section>
    </PublicPageShell>
  );
}
