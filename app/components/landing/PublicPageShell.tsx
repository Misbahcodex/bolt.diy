import React from 'react';
import { LandingFooter } from './LandingFooter';
import { LandingNavbar } from './LandingNavbar';

interface PublicPageShellProps {
  badge: string;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}

export function PublicPageShell({ badge, title, subtitle, children }: PublicPageShellProps) {
  return (
    <div className="orix-landing-canvas min-h-screen w-full flex flex-col">
      <div className="orix-spotlight-top" />
      <LandingNavbar />

      <main className="relative z-10 flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-14 sm:py-20">
        <div className="mb-10">
          <div className="orix-landing-badge mb-4">
            <span>{badge}</span>
          </div>
          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-[var(--orix-landing-text-primary)]">
            {title}
          </h1>
          {subtitle && (
            <p className="mt-3 text-base text-[var(--orix-landing-text-muted)] leading-relaxed">{subtitle}</p>
          )}
        </div>

        <div className="orix-landing-card p-6 sm:p-8 text-sm text-[var(--orix-landing-text-secondary)] leading-relaxed space-y-6">
          {children}
        </div>
      </main>

      <LandingFooter />
    </div>
  );
}
