import React, { useState } from 'react';
import { Link } from 'react-router';

export function LandingBento() {
  const [activeContextChip, setActiveContextChip] = useState<'files' | 'docs'>('files');
  return (
    <section id="solutions" className="relative py-20 sm:py-28 overflow-hidden text-center">
      {/* Downward spotlight */}
      <div className="orix-spotlight-section" />

      <div className="relative z-10 max-w-6xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Eyebrow Badge */}
        <div className="inline-flex items-center justify-center mb-5">
          <div className="orix-landing-badge">
            <span>ORIX Solutions</span>
          </div>
        </div>

        {/* Heading */}
        <h2 className="text-3xl sm:text-4xl md:text-5xl font-bold tracking-tight text-[var(--orix-landing-text-primary)] max-w-3xl mx-auto leading-tight">
          ORIX Provides what you Expect From a Modern Tool.
        </h2>

        {/* Subtitle */}
        <p className="mt-4 text-base sm:text-lg text-[var(--orix-landing-text-muted)] max-w-2xl mx-auto leading-relaxed">
          Seamlessly integrate ORIX into your existing development workflow. Support for all major IDEs, frameworks, and programming languages.
        </p>

        {/* Bento Grid */}
        <div className="mt-14 grid grid-cols-1 md:grid-cols-12 gap-6 sm:gap-8 text-left">
          {/* Bento Card 1: Keys & Secrets (Span 7) */}
          <div className="md:col-span-7 orix-landing-card p-6 sm:p-8 flex flex-col justify-between group">
            <div>
              <div className="w-10 h-10 rounded-xl bg-[var(--orix-landing-subsurface)] border border-[var(--orix-landing-card-border)] flex items-center justify-center text-[var(--orix-rich-teal)] mb-5 shadow-xs">
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                </svg>
              </div>
              <h3 className="text-xl font-bold text-[var(--orix-landing-text-primary)] tracking-tight group-hover:text-[var(--orix-rich-teal)] transition-colors">
                Manage your keys and secrets with ease.
              </h3>
              <p className="mt-2.5 text-sm text-[var(--orix-landing-text-muted)] leading-relaxed">
                Hardware-isolated API vault and environment token management. Securely proxy requests to OpenAI, Anthropic, DeepSeek, and custom providers without exposing client credentials.
              </p>
            </div>

            {/* Visual Node Diagram */}
            <div className="mt-8 p-5 rounded-xl bg-[var(--orix-landing-subsurface)] border border-[var(--orix-landing-card-border)] flex items-center justify-around gap-3 relative overflow-hidden">
              <div className="flex flex-col items-center gap-1.5 z-10">
                <div className="w-10 h-10 rounded-lg bg-[var(--orix-landing-card-bg)] border border-[var(--orix-landing-card-border)] flex items-center justify-center text-[var(--orix-rich-teal)] text-xs font-mono font-bold shadow-xs">
                  API
                </div>
                <span className="text-[11px] font-mono text-[var(--orix-landing-text-muted)]">Vault</span>
              </div>
              <div className="h-0.5 flex-1 bg-gradient-to-r from-[#345B63] via-[#7DB7B0] to-[#345B63] opacity-60" />
              <div className="flex flex-col items-center gap-1.5 z-10">
                <div className="w-11 h-11 rounded-lg bg-[var(--orix-landing-card-bg)] border border-[var(--orix-rich-teal)] flex items-center justify-center text-[var(--orix-rich-teal)] text-xs font-mono font-bold shadow-xs">
                  ✦ ORIX
                </div>
                <span className="text-[11px] font-mono text-[var(--orix-rich-teal)] font-semibold">Gateway</span>
              </div>
              <div className="h-0.5 flex-1 bg-gradient-to-r from-[#345B63] via-[#7DB7B0] to-[#345B63] opacity-60" />
              <div className="flex flex-col items-center gap-1.5 z-10">
                <div className="w-10 h-10 rounded-lg bg-[var(--orix-landing-card-bg)] border border-[var(--orix-landing-card-border)] flex items-center justify-center text-[var(--orix-rich-teal)] text-xs font-mono font-bold shadow-xs">
                  App
                </div>
                <span className="text-[11px] font-mono text-[var(--orix-landing-text-muted)]">Runtime</span>
              </div>
            </div>
          </div>

          {/* Bento Card 2: Control Panel / MCP (Span 5) */}
          <div className="md:col-span-5 orix-landing-card p-6 sm:p-8 flex flex-col justify-between group">
            <div>
              <div className="w-10 h-10 rounded-xl bg-[var(--orix-landing-subsurface)] border border-[var(--orix-landing-card-border)] flex items-center justify-center text-[var(--orix-rich-teal)] mb-5 shadow-xs">
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                </svg>
              </div>
              <h3 className="text-xl font-bold text-[var(--orix-landing-text-primary)] tracking-tight group-hover:text-[var(--orix-rich-teal)] transition-colors">
                Access your info via the Control Panel.
              </h3>
              <p className="mt-2.5 text-sm text-[var(--orix-landing-text-muted)] leading-relaxed">
                Integrate MCP to provide external context for ORIX. You can connect MCP servers from platforms such as Linear, Figma, Slack, and Sentry.
              </p>
            </div>

            {/* MCP Badges */}
            <div className="mt-8 flex flex-wrap gap-2">
              {['Figma MCP', 'Linear Sync', 'Slack Relay', 'Sentry Logs', 'Postgres MCP'].map((mcp) => (
                <span key={mcp} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--orix-landing-subsurface)] border border-[var(--orix-landing-card-border)] text-xs font-mono text-[var(--orix-landing-text-secondary)]">
                  <span className="w-1.5 h-1.5 rounded-full bg-[var(--orix-rich-teal)]" />
                  {mcp}
                </span>
              ))}
            </div>
          </div>

          {/* Bento Card 3: MD Rules (Span 5) */}
          <div className="md:col-span-5 orix-landing-card p-6 sm:p-8 flex flex-col justify-between group">
            <div>
              <div className="w-10 h-10 rounded-xl bg-[var(--orix-landing-subsurface)] border border-[var(--orix-landing-card-border)] flex items-center justify-center text-[var(--orix-rich-teal)] mb-5 shadow-xs">
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                </svg>
              </div>
              <h3 className="text-xl font-bold text-[var(--orix-landing-text-primary)] tracking-tight group-hover:text-[var(--orix-rich-teal)] transition-colors">
                Manage ORIX&apos;s agent using MD files.
              </h3>
              <p className="mt-2.5 text-sm text-[var(--orix-landing-text-muted)] leading-relaxed">
                ORIX.md works seamlessly with agents.md and project rules, allowing you to gather and share information effortlessly with your agents.
              </p>
            </div>

            {/* Markdown Preview */}
            <div className="mt-8 p-3.5 rounded-lg bg-[var(--orix-landing-subsurface)] border border-[var(--orix-landing-card-border)] font-mono text-xs text-[var(--orix-landing-text-muted)] space-y-1">
              <div className="text-[var(--orix-rich-teal)] font-semibold"># ORIX.md (Custom Workspace Rules)</div>
              <div>- Enforce React 19 functional patterns</div>
              <div>- Keep Deep Azure design tokens in sync</div>
              <div className="text-[var(--orix-rich-teal)] font-medium">✔ 3 agent directives active</div>
            </div>
          </div>

          {/* Bento Card 4: Universal Prompt Crafting (Span 7) */}
          <div className="md:col-span-7 orix-landing-card p-6 sm:p-8 flex flex-col justify-between group">
            <div>
              <div className="w-10 h-10 rounded-xl bg-[var(--orix-landing-subsurface)] border border-[var(--orix-landing-card-border)] flex items-center justify-center text-[var(--orix-rich-teal)] mb-5 shadow-xs">
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                </svg>
              </div>
              <h3 className="text-xl font-bold text-[var(--orix-landing-text-primary)] tracking-tight group-hover:text-[var(--orix-rich-teal)] transition-colors">
                An advanced prompt crafting tool
              </h3>
              <p className="mt-2.5 text-sm text-[var(--orix-landing-text-muted)] leading-relaxed">
                Universal Input enhances prompts with context. Use &apos;@&apos; to search files, upload images, or link URLs, while ORIX organizes resources automatically.
              </p>
            </div>

            {/* Prompt Composer Mockup */}
            <div className="mt-8 p-4 rounded-xl bg-[var(--orix-landing-subsurface)] border border-[var(--orix-landing-card-border)] shadow-sm space-y-3">
              <div className="text-xs sm:text-sm text-[var(--orix-landing-text-primary)] font-mono">
                {activeContextChip === 'files' ? (
                  <>
                    Build a modern checkout modal using{' '}
                    <span className="text-[var(--orix-rich-teal)] bg-[var(--orix-landing-badge-bg)] px-1.5 py-0.5 rounded font-semibold">
                      @pricing-schema.ts
                    </span>{' '}
                    and optimize load states.
                  </>
                ) : (
                  <>
                    Connect workspace snapshots using{' '}
                    <span className="text-[var(--orix-rich-teal)] bg-[var(--orix-landing-badge-bg)] px-1.5 py-0.5 rounded font-semibold">
                      @cloud-sync-docs
                    </span>{' '}
                    with conflict detection.
                  </>
                )}
              </div>
              <div className="flex items-center justify-between pt-2 border-t border-[var(--orix-landing-card-border)]">
                <div className="flex items-center gap-1.5 text-xs text-[var(--orix-landing-text-muted)]">
                  <button
                    type="button"
                    onClick={() => setActiveContextChip('files')}
                    className={`px-2 py-0.5 rounded border transition-colors ${
                      activeContextChip === 'files'
                        ? 'bg-[var(--orix-landing-badge-bg)] border-[var(--orix-rich-teal)] text-[var(--orix-landing-text-primary)]'
                        : 'bg-[var(--orix-landing-card-bg)] border-[var(--orix-landing-card-border)]'
                    }`}
                  >
                    @files
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveContextChip('docs')}
                    className={`px-2 py-0.5 rounded border transition-colors ${
                      activeContextChip === 'docs'
                        ? 'bg-[var(--orix-landing-badge-bg)] border-[var(--orix-rich-teal)] text-[var(--orix-landing-text-primary)]'
                        : 'bg-[var(--orix-landing-card-bg)] border-[var(--orix-landing-card-border)]'
                    }`}
                  >
                    @docs
                  </button>
                </div>
                <Link
                  to="/auth/signup"
                  className="px-3 py-1 rounded-full orix-landing-btn-primary !py-1 !px-3 !text-xs !shadow-sm"
                >
                  Run ↗
                </Link>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
