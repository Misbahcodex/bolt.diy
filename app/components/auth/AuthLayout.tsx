import type { ReactNode } from 'react';
import { Link } from 'react-router';

interface AuthLayoutProps {
  title: string;
  subtitle: string;
  error?: string | null;
  statusMessage?: string | null;
  children: ReactNode;
  footer?: ReactNode;
}

/**
 * Minimal, Deep Azure & Teal/Jade ORIX Studio layout shared across `/auth/login`,
 * `/auth/signup`, `/auth/callback`, and `/account`.
 */
export function AuthLayout({ title, subtitle, error, statusMessage, children, footer }: AuthLayoutProps) {
  return (
    <main className="orix-landing-canvas min-h-screen w-full bg-[var(--orix-bg)] text-[var(--orix-text)] flex flex-col items-center justify-center px-4 py-10 relative overflow-hidden">
      <div className="orix-spotlight-top" />

      <div className="relative z-10 w-full max-w-[420px]">
        <div className="mb-8 flex items-center justify-between">
          <Link
            to="/"
            className="inline-flex items-center gap-2.5 text-[var(--orix-text)] hover:text-[var(--orix-accent)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--orix-accent)] rounded-[var(--orix-radius-control)] px-1 py-0.5"
          >
            <span
              className="flex h-8 w-8 items-center justify-center rounded-[var(--orix-radius-control)] border border-[var(--orix-border)] bg-[var(--orix-raised)] text-sm font-semibold text-[var(--orix-accent)] shadow-sm"
              aria-hidden="true"
            >
              <svg
                className="w-4 h-4 text-[var(--orix-accent)]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polygon points="12 2 2 7 12 12 22 7 12 2" />
                <polyline points="2 17 12 22 22 17" />
                <polyline points="2 12 12 17 22 12" />
              </svg>
            </span>
            <span className="text-base font-semibold tracking-tight">
              ORIX <span className="text-[var(--orix-accent)] font-medium text-sm">Studio</span>
            </span>
          </Link>
        </div>

        <section
          aria-labelledby="auth-heading"
          className="rounded-[var(--orix-radius-dialog)] border border-[var(--orix-border)] bg-[var(--orix-panel)] backdrop-blur-md p-6 sm:p-8 shadow-[var(--orix-shadow-lg)]"
        >
          <header className="mb-6">
            <h1 id="auth-heading" className="text-xl font-semibold tracking-tight text-[var(--orix-text)]">
              {title}
            </h1>
            <p className="mt-1.5 text-sm leading-relaxed text-[var(--orix-text-muted)]">{subtitle}</p>
          </header>

          {error && (
            <div
              role="alert"
              aria-live="polite"
              className="mb-5 flex items-start gap-2.5 rounded-[var(--orix-radius-control)] border border-[var(--orix-error)]/40 bg-[var(--orix-error-soft)] px-3.5 py-3 text-sm text-[var(--orix-error)]"
            >
              <span
                className="i-ph:warning-circle mt-0.5 h-4 w-4 shrink-0 text-[var(--orix-error)]"
                aria-hidden="true"
              />
              <span>{error}</span>
            </div>
          )}

          {statusMessage && (
            <div
              role="status"
              aria-live="polite"
              className="mb-5 flex items-start gap-2.5 rounded-[var(--orix-radius-control)] border border-[var(--orix-accent)]/40 bg-[var(--orix-accent-soft)] px-3.5 py-3 text-sm text-[var(--orix-text)]"
            >
              <span
                className="i-ph:check-circle mt-0.5 h-4 w-4 shrink-0 text-[var(--orix-accent)]"
                aria-hidden="true"
              />
              <span>{statusMessage}</span>
            </div>
          )}

          {children}
        </section>

        {footer && <footer className="mt-5 text-center text-sm text-[var(--orix-text-muted)]">{footer}</footer>}
      </div>
    </main>
  );
}
