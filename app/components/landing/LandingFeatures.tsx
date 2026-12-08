import React from 'react';
import { Link } from 'react-router';

const features = [
  {
    title: 'Smart Code Suggestions',
    description: 'Our AI-driven suggestions understand your codebase and adapt to your coding patterns, enhancing your development experience.',
    icon: (
      <svg className="w-5 h-5 text-[var(--orix-rich-teal)]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" />
      </svg>
    ),
  },
  {
    title: 'Smart Code Reviews',
    description: "Get instant insights into your code's quality, security concerns, and suggested best practices before deploying to production.",
    icon: (
      <svg className="w-5 h-5 text-[var(--orix-rich-teal)]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
      </svg>
    ),
  },
  {
    title: 'Instant Bug Detection',
    description: 'Prevent errors by using real-time analysis and smart debugging suggestions that guide developers to root-cause fixes.',
    icon: (
      <svg className="w-5 h-5 text-[var(--orix-rich-teal)]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
      </svg>
    ),
  },
  {
    title: 'Natural Language Search',
    description: 'Easily find code snippets, functions, and detailed documentation through straightforward English queries within a second.',
    icon: (
      <svg className="w-5 h-5 text-[var(--orix-rich-teal)]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
      </svg>
    ),
  },
  {
    title: 'Automated Refactoring',
    description: 'Easily convert outdated legacy code into modern, maintainable solutions with just a single click, streamlining your development process.',
    icon: (
      <svg className="w-5 h-5 text-[var(--orix-rich-teal)]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
      </svg>
    ),
  },
  {
    title: 'Performance Optimization',
    description: 'Automatically identify and fix performance bottlenecks, memory leaks, and redundant compute pipelines in your applications.',
    icon: (
      <svg className="w-5 h-5 text-[var(--orix-rich-teal)]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
      </svg>
    ),
  },
];

export function LandingFeatures() {
  return (
    <section id="features" className="relative py-20 sm:py-28 overflow-hidden text-center">
      {/* Downward ambient spotlight */}
      <div className="orix-spotlight-section" />

      <div className="relative z-10 max-w-6xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Eyebrow Badge */}
        <div className="inline-flex items-center justify-center mb-5">
          <div className="orix-landing-badge">
            <span>ORIX Features</span>
          </div>
        </div>

        {/* Heading */}
        <h2 className="text-3xl sm:text-4xl md:text-5xl font-bold tracking-tight text-[var(--orix-landing-text-primary)] max-w-3xl mx-auto leading-tight">
          Boost your Development Workflow for Better Efficiency!
        </h2>

        {/* Subtitle */}
        <p className="mt-4 text-base sm:text-lg text-[var(--orix-landing-text-muted)] max-w-2xl mx-auto leading-relaxed">
          Watch how our AI assistant transforms your coding experience with intelligent suggestions and automated improvements.
        </p>

        {/* 6 Feature Cards Grid */}
        <div className="mt-14 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 sm:gap-8 text-left">
          {features.map((feature) => (
            <div key={feature.title} className="orix-landing-card p-6 sm:p-7 flex flex-col justify-between group">
              <div>
                <div className="w-11 h-11 rounded-xl bg-[var(--orix-landing-subsurface)] border border-[var(--orix-landing-card-border)] flex items-center justify-center mb-5 shadow-xs group-hover:border-[var(--orix-rich-teal)] transition-all">
                  {feature.icon}
                </div>
                <h3 className="text-lg font-bold text-[var(--orix-landing-text-primary)] tracking-tight group-hover:text-[var(--orix-rich-teal)] transition-colors">
                  {feature.title}
                </h3>
                <p className="mt-2.5 text-sm text-[var(--orix-landing-text-muted)] leading-relaxed">
                  {feature.description}
                </p>
              </div>

              <Link
                to="/docs"
                className="mt-6 inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--orix-rich-teal)] hover:text-[var(--orix-landing-text-primary)] transition-colors"
              >
                <span>Learn more</span>
                <span className="group-hover:translate-x-1 transition-transform">→</span>
              </Link>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
