import React from 'react';
import { Link } from 'react-router';

export function LandingFooter() {
  return (
    <footer className="border-t border-[var(--orix-landing-footer-border)] bg-[var(--orix-landing-footer-bg)] text-[var(--orix-landing-text-muted)] text-sm transition-colors duration-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-14 sm:py-20">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-10">
          {/* Brand Info (Span 5) */}
          <div className="md:col-span-5 space-y-4">
            <Link to="/" className="flex items-center gap-2.5 group">
              <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-[#345B63] to-[#152D35] border border-[#D4ECDD]/40 flex items-center justify-center shadow-[0_0_12px_rgba(52,91,99,0.3)]">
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
              </div>
              <span className="text-base font-bold text-[var(--orix-landing-text-primary)] tracking-tight">
                ORIX <span className="text-[var(--orix-rich-teal)] font-medium text-xs">Studio</span>
              </span>
            </Link>

            <p className="text-xs sm:text-sm text-[var(--orix-landing-text-muted)] max-w-sm leading-relaxed">
              AI-powered application and website development workspace.
            </p>
          </div>

          {/* Nav Links (Span 7) */}
          <div className="md:col-span-7 grid grid-cols-3 gap-6">
            <div>
              <h4 className="text-xs font-bold uppercase tracking-wider text-[var(--orix-landing-text-primary)] mb-4">
                Product
              </h4>
              <ul className="space-y-2.5 text-xs text-[var(--orix-landing-text-muted)]">
                <li>
                  <a href="/#features" className="hover:text-[var(--orix-rich-teal)] transition-colors">
                    Features
                  </a>
                </li>
                <li>
                  <a href="/#how-it-works" className="hover:text-[var(--orix-rich-teal)] transition-colors">
                    How It Works
                  </a>
                </li>
                <li>
                  <a href="/#integrations" className="hover:text-[var(--orix-rich-teal)] transition-colors">
                    Integrations
                  </a>
                </li>
                <li>
                  <a href="/#pricing" className="hover:text-[var(--orix-rich-teal)] transition-colors">
                    Pricing
                  </a>
                </li>
              </ul>
            </div>

            <div>
              <h4 className="text-xs font-bold uppercase tracking-wider text-[var(--orix-landing-text-primary)] mb-4">
                Resources
              </h4>
              <ul className="space-y-2.5 text-xs text-[var(--orix-landing-text-muted)]">
                <li>
                  <Link to="/docs" className="hover:text-[var(--orix-rich-teal)] transition-colors">
                    Documentation
                  </Link>
                </li>
                <li>
                  <Link to="/support" className="hover:text-[var(--orix-rich-teal)] transition-colors">
                    Support
                  </Link>
                </li>
                <li>
                  <Link to="/support/bug-report" className="hover:text-[var(--orix-rich-teal)] transition-colors">
                    Report a Bug
                  </Link>
                </li>
              </ul>
            </div>

            <div>
              <h4 className="text-xs font-bold uppercase tracking-wider text-[var(--orix-landing-text-primary)] mb-4">
                Account &amp; Legal
              </h4>
              <ul className="space-y-2.5 text-xs text-[var(--orix-landing-text-muted)]">
                <li>
                  <Link to="/auth/login" className="hover:text-[var(--orix-rich-teal)] transition-colors">
                    Sign In
                  </Link>
                </li>
                <li>
                  <Link to="/auth/signup" className="hover:text-[var(--orix-rich-teal)] transition-colors">
                    Sign Up
                  </Link>
                </li>
                <li>
                  <Link to="/privacy" className="hover:text-[var(--orix-rich-teal)] transition-colors">
                    Privacy Policy
                  </Link>
                </li>
                <li>
                  <Link to="/terms" className="hover:text-[var(--orix-rich-teal)] transition-colors">
                    Terms of Service
                  </Link>
                </li>
              </ul>
            </div>
          </div>
        </div>

        {/* Bottom Bar */}
        <div className="mt-14 pt-8 border-t border-[var(--orix-landing-card-border)] flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-[var(--orix-landing-text-muted)]">
          <div>Copyright &copy; 2026 ORIX Studio. All rights reserved.</div>
          <div>
            Designed with <span className="text-[var(--orix-rich-teal)] font-semibold">ORIX Design System</span>
          </div>
        </div>
      </div>
    </footer>
  );
}
