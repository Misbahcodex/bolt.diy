import { useState } from 'react';
import { Link, useLoaderData, type LoaderFunctionArgs, type MetaFunction } from 'react-router';
import { PublicPageShell } from '~/components/landing/PublicPageShell';
import { Button } from '~/components/ui/Button';
import { getOptionalAuthUser } from '~/lib/.server/auth/session';

export const meta: MetaFunction = () => [
  { title: 'Report a Bug | ORIX Studio' },
  { name: 'description', content: 'Submit a bug report to the ORIX Studio team.' },
];

export async function loader({ request, context }: LoaderFunctionArgs) {
  const auth = await getOptionalAuthUser(request, context);
  return Response.json(
    {
      authenticated: Boolean(auth.publicUser),
      email: auth.publicUser?.email ?? '',
    },
    { headers: auth.headers },
  );
}

export default function SupportBugReportPage() {
  const { authenticated, email } = useLoaderData<{ authenticated: boolean; email: string }>();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [stepsToReproduce, setStepsToReproduce] = useState('');
  const [expectedBehavior, setExpectedBehavior] = useState('');
  const [contactEmail, setContactEmail] = useState(email);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    if (!title.trim() || description.trim().length < 10) {
      setErrorMessage('Please enter a title and a description of at least 10 characters.');
      return;
    }

    setSubmitting(true);

    try {
      const formData = new FormData();
      formData.set('title', title.trim());
      formData.set('description', description.trim());
      if (stepsToReproduce.trim()) formData.set('stepsToReproduce', stepsToReproduce.trim());
      if (expectedBehavior.trim()) formData.set('expectedBehavior', expectedBehavior.trim());
      if (contactEmail.trim()) formData.set('contactEmail', contactEmail.trim());
      formData.set('includeEnvironmentInfo', 'true');
      formData.set(
        'environmentInfo',
        JSON.stringify({
          browser: typeof navigator !== 'undefined' ? navigator.userAgent : undefined,
          screenResolution:
            typeof window !== 'undefined' ? `${window.innerWidth}x${window.innerHeight}` : undefined,
          orixVersion: '1.0.4',
        }),
      );

      const response = await fetch('/api/bug-report', {
        method: 'POST',
        credentials: 'same-origin',
        body: formData,
      });

      const data = (await response.json().catch(() => ({}))) as {
        success?: boolean;
        message?: string;
        error?: string;
        issueUrl?: string;
      };

      if (!response.ok || !data.success) {
        setErrorMessage(data.error || `Unable to submit bug report (${response.status}).`);
        return;
      }

      setSuccessMessage(
        data.issueUrl
          ? `${data.message ?? 'Bug report submitted.'} Reference: ${data.issueUrl}`
          : data.message ?? 'Bug report submitted successfully.',
      );
      setTitle('');
      setDescription('');
      setStepsToReproduce('');
      setExpectedBehavior('');
    } catch {
      setErrorMessage('Network error while submitting your bug report. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <PublicPageShell
      badge="Issue Tracker"
      title="Report a Bug"
      subtitle="Submit a reproducible bug report directly through ORIX Studio."
    >
      {!authenticated ? (
        <div className="space-y-4">
          <p>Please sign in to submit an authenticated bug report so we can protect issue tracking from abuse.</p>
          <div className="flex flex-wrap gap-3">
            <Link to="/auth/login?redirectTo=%2Fsupport%2Fbug-report" className="orix-landing-btn-primary !px-5 !py-2.5 !text-sm">
              Sign In to Report a Bug
            </Link>
            <Link to="/support" className="orix-landing-btn-secondary !px-5 !py-2.5 !text-sm">
              Back to Support
            </Link>
          </div>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          {errorMessage && (
            <div role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-400">
              {errorMessage}
            </div>
          )}
          {successMessage && (
            <div role="status" className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-400">
              {successMessage}
            </div>
          )}

          <div>
            <label htmlFor="bug-title" className="block text-xs font-medium text-[var(--orix-landing-text-primary)] mb-1">
              Summary Title *
            </label>
            <input
              id="bug-title"
              type="text"
              maxLength={100}
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Brief summary of the issue"
              className="w-full h-11 rounded-lg border border-[var(--orix-landing-card-border)] bg-[var(--orix-landing-subsurface)] px-3 text-sm text-[var(--orix-landing-text-primary)]"
            />
          </div>

          <div>
            <label htmlFor="bug-description" className="block text-xs font-medium text-[var(--orix-landing-text-primary)] mb-1">
              What happened? * (min 10 characters)
            </label>
            <textarea
              id="bug-description"
              rows={4}
              maxLength={2000}
              required
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Describe the behavior and any error message you observed..."
              className="w-full rounded-lg border border-[var(--orix-landing-card-border)] bg-[var(--orix-landing-subsurface)] p-3 text-sm text-[var(--orix-landing-text-primary)]"
            />
          </div>

          <div>
            <label htmlFor="bug-steps" className="block text-xs font-medium text-[var(--orix-landing-text-primary)] mb-1">
              Steps to Reproduce (optional)
            </label>
            <textarea
              id="bug-steps"
              rows={3}
              maxLength={1000}
              value={stepsToReproduce}
              onChange={(e) => setStepsToReproduce(e.target.value)}
              placeholder="1. Open /studio..."
              className="w-full rounded-lg border border-[var(--orix-landing-card-border)] bg-[var(--orix-landing-subsurface)] p-3 text-sm text-[var(--orix-landing-text-primary)]"
            />
          </div>

          <div>
            <label htmlFor="bug-expected" className="block text-xs font-medium text-[var(--orix-landing-text-primary)] mb-1">
              Expected Behavior (optional)
            </label>
            <textarea
              id="bug-expected"
              rows={2}
              maxLength={1000}
              value={expectedBehavior}
              onChange={(e) => setExpectedBehavior(e.target.value)}
              placeholder="What you expected to happen instead..."
              className="w-full rounded-lg border border-[var(--orix-landing-card-border)] bg-[var(--orix-landing-subsurface)] p-3 text-sm text-[var(--orix-landing-text-primary)]"
            />
          </div>

          <div>
            <label htmlFor="bug-email" className="block text-xs font-medium text-[var(--orix-landing-text-primary)] mb-1">
              Contact Email (optional)
            </label>
            <input
              id="bug-email"
              type="email"
              value={contactEmail}
              onChange={(e) => setContactEmail(e.target.value)}
              placeholder="you@example.com"
              className="w-full h-11 rounded-lg border border-[var(--orix-landing-card-border)] bg-[var(--orix-landing-subsurface)] px-3 text-sm text-[var(--orix-landing-text-primary)]"
            />
          </div>

          <Button
            type="submit"
            disabled={submitting}
            className="h-11 px-6 rounded-lg !bg-gradient-to-r !from-[#345B63] !to-[#152D35] border border-[#D4ECDD]/40 text-sm font-medium !text-[#F8FFFE] hover:brightness-110"
          >
            {submitting ? 'Submitting report…' : 'Submit Bug Report'}
          </Button>
        </form>
      )}
    </PublicPageShell>
  );
}
