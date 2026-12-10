import React, { useState } from 'react';
import { Link } from 'react-router';

export function LandingPricing() {
  const [isYearly, setIsYearly] = useState(true);

  return (
    <section id="pricing" className="relative py-20 sm:py-28 overflow-hidden text-center">
      {/* Downward spotlight */}
      <div className="orix-spotlight-section" />

      <div className="relative z-10 max-w-5xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Eyebrow Badge */}
        <div className="inline-flex items-center justify-center mb-5">
          <div className="orix-landing-badge">
            <span>Pricing Plan</span>
          </div>
        </div>

        {/* Heading */}
        <h2 className="text-3xl sm:text-4xl md:text-5xl font-bold tracking-tight text-[var(--orix-landing-text-primary)] max-w-3xl mx-auto leading-tight">
          Simple, Transparent Pricing
        </h2>

        {/* Subtitle */}
        <p className="mt-4 text-base sm:text-lg text-[var(--orix-landing-text-muted)] max-w-2xl mx-auto leading-relaxed">
          Start free with built-in AI credits. Commercial Pro subscriptions are in pre-launch preparation.
        </p>

        {/* Billing Switcher (Monthly / Yearly) */}
        <div className="mt-10 flex items-center justify-center gap-3">
          <span
            className={`text-sm font-medium ${!isYearly ? 'text-[var(--orix-landing-text-primary)]' : 'text-[var(--orix-landing-text-muted)]'}`}
          >
            Monthly
          </span>
          <button
            type="button"
            onClick={() => setIsYearly(!isYearly)}
            className="w-14 h-7 rounded-full bg-[var(--orix-landing-subsurface)] border border-[var(--orix-landing-card-border)] p-1 flex items-center transition-colors relative cursor-pointer"
            aria-label="Toggle billing duration"
          >
            <div
              className={`w-5 h-5 rounded-full shadow-sm transform transition-transform duration-200 ${
                isYearly
                  ? 'translate-x-7 bg-[var(--orix-rich-teal)]'
                  : 'translate-x-0 bg-[var(--orix-landing-text-muted)]'
              }`}
            />
          </button>
          <div className="flex items-center gap-2">
            <span
              className={`text-sm font-medium ${isYearly ? 'text-[var(--orix-landing-text-primary)]' : 'text-[var(--orix-landing-text-muted)]'}`}
            >
              Yearly
            </span>
            <span className="px-2 py-0.5 rounded-full bg-[var(--orix-landing-badge-bg)] border border-[var(--orix-landing-badge-border)] text-[11px] font-semibold text-[var(--orix-landing-badge-text)]">
              Save 20%
            </span>
          </div>
        </div>

        {/* 2 Pricing Cards */}
        <div className="mt-14 grid grid-cols-1 md:grid-cols-2 gap-8 text-left max-w-4xl mx-auto">
          {/* Card 1: Starter (Free) */}
          <div className="orix-landing-card p-8 flex flex-col justify-between relative shadow-md">
            <div className="absolute top-5 right-5 px-3 py-1 rounded-full bg-[var(--orix-landing-badge-bg)] border border-[var(--orix-landing-badge-border)] text-xs font-semibold text-[var(--orix-landing-badge-text)]">
              Available Now
            </div>

            <div>
              <div className="w-10 h-10 rounded-xl bg-[var(--orix-landing-subsurface)] border border-[var(--orix-landing-card-border)] flex items-center justify-center text-sm font-bold text-[var(--orix-rich-teal)] mb-5">
                ✦
              </div>
              <h3 className="text-2xl font-bold text-[var(--orix-landing-text-primary)] tracking-tight">Starter</h3>
              <p className="mt-2 text-sm text-[var(--orix-landing-text-muted)]">
                Explore ORIX Studio with free initial credits and full workspace access.
              </p>

              {/* Price */}
              <div className="mt-6 flex items-baseline gap-1">
                <span className="text-4xl sm:text-5xl font-extrabold text-[var(--orix-landing-text-primary)] font-mono">
                  $0
                </span>
                <span className="text-sm text-[var(--orix-landing-text-muted)] font-medium">/forever</span>
              </div>

              {/* CTA Button */}
              <Link to="/auth/signup" className="mt-6 orix-landing-btn-primary w-full text-center !py-3 !text-sm">
                Get Started Free
              </Link>

              {/* Feature List */}
              <div className="mt-8 pt-6 border-t border-[var(--orix-landing-card-border)] space-y-3">
                <div className="text-xs font-semibold text-[var(--orix-rich-teal)] tracking-wider mb-3">
                  What&apos;s included:
                </div>
                {[
                  'Starter AI credit allocation on signup',
                  'Managed AI Gateway routing & failover',
                  'Browser WebContainer preview & terminal',
                  'Cloud project sync & ZIP export',
                  'GitHub, Vercel & Netlify deployment tools',
                ].map((feat) => (
                  <div
                    key={feat}
                    className="flex items-center gap-2.5 text-sm text-[var(--orix-landing-text-secondary)]"
                  >
                    <svg
                      className="w-4 h-4 text-[var(--orix-rich-teal)] flex-shrink-0"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                      strokeWidth={2.5}
                    >
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                    </svg>
                    <span>{feat}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Card 2: Pro (Target MVP Tier — Billing Pending Provider Approval) */}
          <div className="orix-landing-card p-8 flex flex-col justify-between relative">
            <div className="absolute top-5 right-5 px-3 py-1 rounded-full bg-[var(--orix-landing-subsurface)] border border-[var(--orix-landing-card-border)] text-xs font-medium text-[var(--orix-landing-text-muted)]">
              Target MVP Plan
            </div>

            <div>
              <div className="w-10 h-10 rounded-xl bg-[var(--orix-landing-subsurface)] border border-[var(--orix-landing-card-border)] flex items-center justify-center text-sm font-bold text-[var(--orix-rich-teal)] mb-5">
                ❖
              </div>
              <h3 className="text-2xl font-bold text-[var(--orix-landing-text-primary)] tracking-tight">Pro</h3>
              <p className="mt-2 text-sm text-[var(--orix-landing-text-muted)]">
                Planned monthly tier for solo developers &amp; builders shipping daily.
              </p>

              {/* Price */}
              <div className="mt-6 flex items-baseline gap-1">
                <span className="text-4xl sm:text-5xl font-extrabold text-[var(--orix-landing-text-primary)] font-mono">
                  ${isYearly ? '8' : '10'}
                </span>
                <span className="text-sm text-[var(--orix-landing-text-muted)] font-medium">/per month (target)</span>
              </div>

              {/* Honest Unavailable Checkout CTA */}
              <button
                type="button"
                disabled
                aria-disabled="true"
                title="Commercial checkout launches once the payment provider is finalized."
                className="mt-6 w-full rounded-full border border-[var(--orix-landing-card-border)] bg-[var(--orix-landing-subsurface)] px-4 py-3 text-center text-sm font-medium text-[var(--orix-landing-text-muted)] opacity-75 cursor-not-allowed"
              >
                Checkout Coming Soon
              </button>

              <p className="mt-2 text-[11px] text-[var(--orix-landing-text-muted)] text-center">
                Questions about plans?{' '}
                <Link to="/support" className="text-[var(--orix-rich-teal)] underline">
                  Visit Support
                </Link>
              </p>

              {/* Feature List */}
              <div className="mt-6 pt-6 border-t border-[var(--orix-landing-card-border)] space-y-3">
                <div className="text-xs font-semibold text-[var(--orix-rich-teal)] tracking-wider mb-3">
                  Planned Pro benefits:
                </div>
                {[
                  'Everything in Starter',
                  'Expanded configurable monthly credit cap',
                  'Higher AI Gateway concurrency limits',
                  'Cross-device cloud snapshot history',
                  'Priority bug & support handling',
                ].map((feat) => (
                  <div
                    key={feat}
                    className="flex items-center gap-2.5 text-sm text-[var(--orix-landing-text-secondary)]"
                  >
                    <svg
                      className="w-4 h-4 text-[var(--orix-rich-teal)] flex-shrink-0"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                      strokeWidth={2.5}
                    >
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                    </svg>
                    <span>{feat}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
