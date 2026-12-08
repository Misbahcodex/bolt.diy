import React from 'react';
import { Link } from 'react-router';

export function LandingCta() {
  return (
    <section className="relative py-24 sm:py-32 overflow-hidden text-center">
      {/* Central Glowing Beacon */}
      <div className="orix-spotlight-beacon" />

      <div className="relative z-10 max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Glowing Beacon Logo */}
        <div className="w-16 h-16 mx-auto rounded-2xl bg-gradient-to-br from-[#345B63] to-[#152D35] border border-[#D4ECDD]/60 flex items-center justify-center shadow-[0_0_35px_rgba(52,91,99,0.5)] mb-8">
          <svg className="w-8 h-8 text-[#D4ECDD]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <polygon points="12 2 2 7 12 12 22 7 12 2" />
            <polyline points="2 17 12 22 22 17" />
            <polyline points="2 12 12 17 22 12" />
          </svg>
        </div>

        {/* Heading */}
        <h2 className="text-3xl sm:text-4xl md:text-5xl font-extrabold tracking-tight text-[var(--orix-landing-text-primary)] leading-tight">
          Unlock Your Potential — Begin <br className="hidden sm:inline" />
          <span className="orix-landing-heading-gradient">
            Your Free Trial Today!
          </span>
        </h2>

        {/* Subtitle */}
        <p className="mt-4 text-base sm:text-lg text-[var(--orix-landing-text-muted)] max-w-2xl mx-auto leading-relaxed">
          Transform your development workflow with intelligent code completion, automated refactoring, and instant bug detection.
        </p>

        {/* Primary CTA */}
        <div className="mt-8 flex flex-col sm:flex-row items-center justify-center gap-4">
          <Link
            to="/auth/signup"
            className="orix-landing-btn-primary !py-4 !px-9 !text-base group"
          >
            <span>Start Free Trial</span>
            <svg className="w-4 h-4 group-hover:translate-x-1 transition-transform" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 4.5L21 12m0 0l-7.5 7.5M21 12H3" />
            </svg>
          </Link>
          <Link
            to="/auth/login"
            className="orix-landing-btn-secondary !py-4 !px-8 !text-base"
          >
            <span>Sign in to Account</span>
          </Link>
        </div>
      </div>
    </section>
  );
}
