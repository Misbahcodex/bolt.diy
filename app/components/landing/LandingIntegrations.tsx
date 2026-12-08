import React from 'react';

const integrations = [
  { name: 'GitHub', category: 'Source Control' },
  { name: 'GitLab', category: 'DevOps' },
  { name: 'Supabase', category: 'Database & Auth' },
  { name: 'Vercel', category: 'Deployments' },
  { name: 'Netlify', category: 'Hosting' },
  { name: 'Docker', category: 'Containers' },
  { name: 'TypeScript', category: 'Language' },
  { name: 'React', category: 'Framework' },
  { name: 'Next.js', category: 'Fullstack' },
  { name: 'Python', category: 'Runtime' },
  { name: 'PostgreSQL', category: 'Relational DB' },
  { name: 'Linear', category: 'Project Sync' },
  { name: 'Figma', category: 'Design Tokens' },
  { name: 'Slack', category: 'Notifications' },
  { name: 'Sentry', category: 'Telemetry' },
  { name: 'AWS Cloud', category: 'Cloud Infra' },
];

export function LandingIntegrations() {
  return (
    <section id="integrations" className="relative py-20 sm:py-28 overflow-hidden text-center">
      {/* Downward spotlight */}
      <div className="orix-spotlight-section" />

      <div className="relative z-10 max-w-6xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Eyebrow Badge */}
        <div className="inline-flex items-center justify-center mb-5">
          <div className="orix-landing-badge">
            <span>Integrations</span>
          </div>
        </div>

        {/* Heading */}
        <h2 className="text-3xl sm:text-4xl md:text-5xl font-bold tracking-tight text-[var(--orix-landing-text-primary)] max-w-3xl mx-auto leading-tight">
          An Effective Data Protection Strategy Tailored for Your Environment
        </h2>

        {/* Subtitle */}
        <p className="mt-4 text-base sm:text-lg text-[var(--orix-landing-text-muted)] max-w-2xl mx-auto leading-relaxed">
          Seamlessly connect with the tools and cloud infrastructure you already use every day.
        </p>

        {/* 16 Integration Grid */}
        <div className="mt-14 grid grid-cols-2 sm:grid-cols-4 md:grid-cols-8 gap-4 sm:gap-5">
          {integrations.map((item) => (
            <div
              key={item.name}
              className="orix-landing-card p-4 flex flex-col items-center justify-center text-center group"
            >
              <div className="w-12 h-12 rounded-xl bg-[var(--orix-landing-subsurface)] border border-[var(--orix-landing-card-border)] flex items-center justify-center text-sm font-bold text-[var(--orix-rich-teal)] mb-3 shadow-xs group-hover:scale-105 group-hover:border-[var(--orix-rich-teal)] transition-all">
                {item.name.slice(0, 2).toUpperCase()}
              </div>
              <span className="text-xs font-semibold text-[var(--orix-landing-text-primary)] group-hover:text-[var(--orix-rich-teal)] transition-colors truncate w-full">
                {item.name}
              </span>
              <span className="text-[10px] text-[var(--orix-landing-text-muted)] truncate w-full mt-0.5">
                {item.category}
              </span>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
