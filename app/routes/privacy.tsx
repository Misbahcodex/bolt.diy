import type { MetaFunction } from 'react-router';
import { PublicPageShell } from '~/components/landing/PublicPageShell';

export const meta: MetaFunction = () => [
  { title: 'Privacy Policy (Draft) | ORIX Studio' },
  { name: 'description', content: 'ORIX Studio privacy notice and data handling overview.' },
];

export default function PrivacyPage() {
  return (
    <PublicPageShell
      badge="Legal Notice — Pending Legal Review"
      title="Privacy Policy"
      subtitle="Draft technical privacy overview for ORIX Studio. Final legal entity details and compliance text require formal legal review before commercial launch."
    >
      <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-xs text-[var(--orix-landing-text-primary)]">
        <strong>LEGAL REVIEW REQUIRED:</strong> Formal data-controller entity details, registered mailing address,
        retention schedules, and regional compliance terms (GDPR/CCPA/local regulations) are pending official legal
        review and approval.
      </div>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-[var(--orix-landing-text-primary)]">1. Authentication &amp; Profile Data</h2>
        <p>
          ORIX Studio uses Supabase Authentication to verify user sessions via email/password and optional configured
          OAuth callbacks. Core profile metadata (`email`, optional `full_name`, `avatar_url`, `country`) and credit
          ledger records are stored in Supabase PostgreSQL protected by Row Level Security (RLS).
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-[var(--orix-landing-text-primary)]">2. Projects, Conversations &amp; Snapshots</h2>
        <p>
          Authenticated workspace projects, conversations, and ZIP snapshots are stored under tenant-isolated records in
          Supabase PostgreSQL and private object storage scoped to your user ID, alongside a browser IndexedDB cache
          for fast local workspace loading.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-[var(--orix-landing-text-primary)]">3. AI Gateway Processing</h2>
        <p>
          When submitting prompts in Managed AI mode, requests are routed server-side through the ORIX AI Gateway.
          API audit records track numeric token counts, timing, and credit usage without exposing server credentials to
          browser clients. Third-party model provider terms depend on the active backend provider configuration.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-[var(--orix-landing-text-primary)]">4. Pending Governance Items</h2>
        <p>
          Official data protection contact details, data export/deletion SLA commitments, and sub-processor disclosures
          will be published here once approved by company leadership and legal counsel.
        </p>
      </section>
    </PublicPageShell>
  );
}
