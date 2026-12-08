import React, { useState } from 'react';
import { Link } from 'react-router';
import { ThemeSwitch } from '~/components/ui/ThemeSwitch';

export function LandingNavbar() {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  return (
    <header className="sticky top-0 z-50 w-full border-b border-[var(--orix-landing-nav-border)] bg-[var(--orix-landing-nav-bg)] backdrop-blur-md transition-colors duration-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
        {/* Brand Logo */}
        <Link to="/" className="flex items-center gap-2.5 group">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-[#345B63] to-[#152D35] border border-[#D4ECDD]/40 flex items-center justify-center shadow-[0_0_15px_rgba(52,91,99,0.3)] group-hover:shadow-[0_0_22px_rgba(212,236,221,0.5)] transition-all">
            <svg className="w-5 h-5 text-[#D4ECDD]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <polygon points="12 2 2 7 12 12 22 7 12 2" />
              <polyline points="2 17 12 22 22 17" />
              <polyline points="2 12 12 17 22 12" />
            </svg>
          </div>
          <span className="text-lg font-bold tracking-tight text-[var(--orix-landing-text-primary)] group-hover:text-[var(--orix-landing-text-secondary)] transition-colors">
            ORIX <span className="text-[var(--orix-rich-teal)] font-semibold text-sm">Studio</span>
          </span>
        </Link>

        {/* Center Nav Links */}
        <nav className="hidden md:flex items-center gap-8 text-sm font-medium text-[var(--orix-landing-text-secondary)]">
          <a href="/#features" className="hover:text-[var(--orix-landing-text-primary)] transition-colors">Features</a>
          <a href="/#how-it-works" className="hover:text-[var(--orix-landing-text-primary)] transition-colors">How It Works</a>
          <a href="/#solutions" className="hover:text-[var(--orix-landing-text-primary)] transition-colors">Solutions</a>
          <a href="/#integrations" className="hover:text-[var(--orix-landing-text-primary)] transition-colors">Integrations</a>
          <a href="/#pricing" className="hover:text-[var(--orix-landing-text-primary)] transition-colors">Pricing</a>
          <a href="/#testimonials" className="hover:text-[var(--orix-landing-text-primary)] transition-colors">Reviews</a>
        </nav>

        {/* Action Buttons & Theme Switch */}
        <div className="hidden sm:flex items-center gap-3">
          <ThemeSwitch />
          <Link
            to="/auth/login"
            className="text-sm font-medium text-[var(--orix-landing-text-secondary)] hover:text-[var(--orix-landing-text-primary)] px-3 py-1.5 rounded-full border border-transparent hover:border-[var(--orix-landing-card-border)] transition-colors"
          >
            Sign In
          </Link>
          <Link
            to="/auth/signup"
            className="orix-landing-btn-primary !py-2 !px-4 !text-xs !font-semibold"
          >
            Sign Up
          </Link>
        </div>

        {/* Mobile menu toggle & Theme toggle */}
        <div className="flex items-center gap-2 sm:hidden">
          <Link
            to="/auth/login"
            className="text-xs font-semibold text-[var(--orix-landing-text-primary)] px-2.5 py-1.5 rounded-lg border border-[var(--orix-landing-card-border)] hover:border-[var(--orix-rich-teal)] transition-colors"
          >
            Sign In
          </Link>
          <ThemeSwitch />
          <button
            type="button"
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            className="p-2 text-[var(--orix-landing-text-primary)] hover:bg-[var(--orix-landing-card-bg)] rounded-lg border border-[var(--orix-landing-card-border)]"
            aria-label="Toggle menu"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              {mobileMenuOpen ? (
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              ) : (
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
              )}
            </svg>
          </button>
        </div>
      </div>

      {/* Mobile Menu Dropdown */}
      {mobileMenuOpen && (
        <div className="md:hidden border-b border-[var(--orix-landing-nav-border)] bg-[var(--orix-landing-nav-bg)] px-4 pt-3 pb-5 space-y-3">
          <a
            href="/#features"
            onClick={() => setMobileMenuOpen(false)}
            className="block text-sm font-medium text-[var(--orix-landing-text-secondary)] hover:text-[var(--orix-landing-text-primary)] py-1"
          >
            Features
          </a>
          <a
            href="/#how-it-works"
            onClick={() => setMobileMenuOpen(false)}
            className="block text-sm font-medium text-[var(--orix-landing-text-secondary)] hover:text-[var(--orix-landing-text-primary)] py-1"
          >
            How It Works
          </a>
          <a
            href="/#solutions"
            onClick={() => setMobileMenuOpen(false)}
            className="block text-sm font-medium text-[var(--orix-landing-text-secondary)] hover:text-[var(--orix-landing-text-primary)] py-1"
          >
            Solutions
          </a>
          <a
            href="/#integrations"
            onClick={() => setMobileMenuOpen(false)}
            className="block text-sm font-medium text-[var(--orix-landing-text-secondary)] hover:text-[var(--orix-landing-text-primary)] py-1"
          >
            Integrations
          </a>
          <a
            href="/#pricing"
            onClick={() => setMobileMenuOpen(false)}
            className="block text-sm font-medium text-[var(--orix-landing-text-secondary)] hover:text-[var(--orix-landing-text-primary)] py-1"
          >
            Pricing
          </a>
          <a
            href="/#testimonials"
            onClick={() => setMobileMenuOpen(false)}
            className="block text-sm font-medium text-[var(--orix-landing-text-secondary)] hover:text-[var(--orix-landing-text-primary)] py-1"
          >
            Reviews
          </a>
          <div className="pt-3 border-t border-[var(--orix-landing-card-border)] flex flex-col gap-2">
            <Link
              to="/auth/login"
              className="orix-landing-btn-secondary w-full text-center !py-2.5"
            >
              Sign In
            </Link>
            <Link
              to="/auth/signup"
              className="orix-landing-btn-primary w-full text-center !py-2.5"
            >
              Sign Up
            </Link>
          </div>
        </div>
      )}
    </header>
  );
}
