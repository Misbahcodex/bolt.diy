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
    <main className="orix-landing-canvas min-h-screen w-full bg-[#070e17] text-[#F8FFFE] flex flex-col items-center justify-center px-4 py-10 relative overflow-hidden">
      <div
        className="orix-spotlight-top"
        style={{
          background:
            'radial-gradient(ellipse 70% 60% at 50% -10%, rgba(52, 91, 99, 0.45) 0%, rgba(212, 236, 221, 0.14) 35%, transparent 70%)',
        }}
      />

      <div className="relative z-10 w-full max-w-[420px]">
        <div className="mb-8 flex items-center justify-between">
          <Link
            to="/"
            className="inline-flex items-center gap-2.5 text-[#F8FFFE] hover:text-[#D4ECDD] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7DB7B0] rounded-md px-1 py-0.5"
          >
            <span
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#D4ECDD]/40 bg-gradient-to-br from-[#345B63] to-[#152D35] text-sm font-semibold text-[#D4ECDD] shadow-[0_0_14px_rgba(52,91,99,0.45)]"
              aria-hidden="true"
            >
              <svg
                className="w-4 h-4 text-[#D4ECDD]"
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
              ORIX <span className="text-[#D4ECDD] font-medium text-sm">Studio</span>
            </span>
          </Link>
        </div>

        <section
          aria-labelledby="auth-heading"
          className="rounded-2xl border border-[#345B63]/45 bg-[#112031]/85 backdrop-blur-md p-6 sm:p-8 shadow-[0_18px_48px_rgba(0,0,0,0.45)]"
        >
          <header className="mb-6">
            <h1 id="auth-heading" className="text-xl font-semibold tracking-tight text-[#F8FFFE]">
              {title}
            </h1>
            <p className="mt-1.5 text-sm leading-relaxed text-[#A9BBC2]">{subtitle}</p>
          </header>

          {error && (
            <div
              role="alert"
              aria-live="polite"
              className="mb-5 flex items-start gap-2.5 rounded-lg border border-red-500/35 bg-red-500/10 px-3.5 py-3 text-sm text-red-200"
            >
              <span className="i-ph:warning-circle mt-0.5 h-4 w-4 shrink-0 text-red-400" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          {statusMessage && (
            <div
              role="status"
              aria-live="polite"
              className="mb-5 flex items-start gap-2.5 rounded-lg border border-[#7DB7B0]/40 bg-[#152D35]/80 px-3.5 py-3 text-sm text-[#D4ECDD]"
            >
              <span className="i-ph:check-circle mt-0.5 h-4 w-4 shrink-0 text-[#7DB7B0]" aria-hidden="true" />
              <span>{statusMessage}</span>
            </div>
          )}

          {children}
        </section>

        {footer && <footer className="mt-5 text-center text-sm text-[#A9BBC2]">{footer}</footer>}
      </div>
    </main>
  );
}
