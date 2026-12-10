import React from 'react';

const logos = [
  { name: 'DevSphere', icon: 'M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5' },
  {
    name: 'StackFlow',
    icon: 'M16.5 9.4 7.55 4.24a1.78 1.78 0 0 0-2.5 1.55v12.42a1.78 1.78 0 0 0 2.5 1.55L16.5 14.6a1.78 1.78 0 0 0 0-3.2z',
  },
  { name: 'SyntaxCore', icon: 'M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z' },
  { name: 'CloudZero', icon: 'M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z' },
  { name: 'NextEngine', icon: 'M13 2L3 14h9l-1 8 10-12h-9l1-8z' },
];

export function LandingLogos() {
  return (
    <div className="py-12 border-y border-[var(--orix-landing-card-border)] bg-[var(--orix-landing-subsurface)] transition-colors duration-200">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8">
        <p className="text-center text-xs tracking-widest text-[var(--orix-landing-text-muted)] font-semibold mb-8">
          Powering next-generation software development teams
        </p>
        <div className="flex flex-wrap items-center justify-center gap-8 sm:gap-14 md:gap-20 opacity-80 hover:opacity-100 transition-opacity">
          {logos.map((logo) => (
            <div key={logo.name} className="flex items-center gap-2.5 text-[var(--orix-landing-text-secondary)]">
              <svg
                className="w-5 h-5 text-[var(--orix-rich-teal)] group-hover:text-[var(--orix-landing-text-primary)] transition-colors"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path strokeLinecap="round" strokeLinejoin="round" d={logo.icon} />
              </svg>
              <span className="text-sm font-semibold tracking-wide font-mono">{logo.name}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
