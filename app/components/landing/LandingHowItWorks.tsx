import React from 'react';

export function LandingHowItWorks() {
  return (
    <section id="how-it-works" className="relative py-20 sm:py-28 overflow-hidden text-center">
      {/* Spotlight for section */}
      <div className="orix-spotlight-section" />

      <div className="relative z-10 max-w-6xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Eyebrow Badge */}
        <div className="inline-flex items-center justify-center mb-5">
          <div className="orix-landing-badge">
            <span>How it Works</span>
          </div>
        </div>

        {/* Heading */}
        <h2 className="text-3xl sm:text-4xl md:text-5xl font-bold tracking-tight text-[var(--orix-landing-text-primary)] max-w-3xl mx-auto leading-tight">
          Discover the Power of AI Today!
        </h2>

        {/* Subtitle */}
        <p className="mt-4 text-base sm:text-lg text-[var(--orix-landing-text-muted)] max-w-2xl mx-auto leading-relaxed">
          Watch how our AI assistant transforms your coding experience with intelligent suggestions and automated
          improvements.
        </p>

        {/* Central Terminal / AI Interaction Canvas */}
        <div className="mt-12 max-w-4xl mx-auto">
          <div className="orix-code-window text-left shadow-[var(--orix-shadow-lg)]">
            <div className="flex items-center justify-between px-4 py-2 bg-[var(--orix-panel)] border-b border-[var(--orix-border)] text-xs text-[var(--orix-text-muted)]">
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-[var(--orix-error)]/80" />
                <span className="w-2.5 h-2.5 rounded-full bg-[var(--orix-warning)]/80" />
                <span className="w-2.5 h-2.5 rounded-full bg-[var(--orix-success)]/80" />
                <span className="ml-2 font-mono text-xs text-[var(--orix-text)]">terminal — orix dev</span>
              </div>
              <span className="text-[11px] font-mono text-[var(--orix-accent)]">localhost:5173</span>
            </div>

            <div className="p-5 font-mono text-xs sm:text-sm text-[var(--orix-text-muted)] space-y-2 bg-[var(--orix-bg)]">
              <div className="text-[var(--orix-accent)] font-bold">
                $ orix analyze --target=app/components/AuthPipeline.tsx
              </div>
              <div className="text-[var(--orix-text)]">[1/3] Scanning AST tree and dependency graph...</div>
              <div className="text-[var(--orix-success)]">✔ 0 critical CVE vulnerabilities found.</div>
              <div className="text-[var(--orix-text)]">
                ✦ Detected 2 state re-renders eligible for automatic memoization.
              </div>
              <div className="p-3 bg-[var(--orix-panel)] rounded-[var(--orix-radius-control)] border border-[var(--orix-border)] text-xs">
                <span className="text-[var(--orix-warning)] font-semibold">Diff Summary:</span> Replaced 4 nested
                callbacks with reactive signal state. Bundle footprint decreased by 14.2 kB.
              </div>
            </div>
          </div>
        </div>

        {/* 2 Feature Cards Side-by-Side */}
        <div className="mt-12 grid grid-cols-1 md:grid-cols-2 gap-8 text-left max-w-5xl mx-auto">
          {/* Card 1: Bug Detection & Fix */}
          <div className="orix-landing-card p-6 sm:p-8 flex flex-col justify-between">
            <div>
              <div className="w-10 h-10 rounded-xl bg-[var(--orix-landing-subsurface)] border border-[var(--orix-landing-card-border)] flex items-center justify-center text-[var(--orix-rich-teal)] mb-5 shadow-xs">
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
                  />
                </svg>
              </div>
              <h3 className="text-xl font-bold text-[var(--orix-landing-text-primary)] tracking-tight">
                Bug Detection & Fix
              </h3>
              <p className="mt-2 text-sm text-[var(--orix-landing-text-muted)] leading-relaxed">
                Detect and suggest fixes for common bugs in real-time before code is committed.
              </p>
            </div>

            {/* Code Diff Preview */}
            <div className="mt-6 rounded-[var(--orix-radius-control)] bg-[var(--orix-bg)] border border-[var(--orix-border)] p-3.5 font-mono text-xs overflow-x-auto space-y-1">
              <div className="text-[var(--orix-error)] bg-[var(--orix-error)]/10 px-2 py-0.5 rounded">
                - return data.map(item =&gt; item.user.profile.id);
              </div>
              <div className="text-[var(--orix-success)] bg-[var(--orix-success)]/15 px-2 py-0.5 rounded font-medium">
                + return data?.map(item =&gt; item?.user?.profile?.id ?? null);
              </div>
            </div>
          </div>

          {/* Card 2: Improving Code Structure */}
          <div className="orix-landing-card p-6 sm:p-8 flex flex-col justify-between">
            <div>
              <div className="w-10 h-10 rounded-xl bg-[var(--orix-landing-subsurface)] border border-[var(--orix-landing-card-border)] flex items-center justify-center text-[var(--orix-rich-teal)] mb-5 shadow-xs">
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M4 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2V6zM14 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2V6zM4 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2zM14 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2v-2z"
                  />
                </svg>
              </div>
              <h3 className="text-xl font-bold text-[var(--orix-landing-text-primary)] tracking-tight">
                Improving Code Structure
              </h3>
              <p className="mt-2 text-sm text-[var(--orix-landing-text-muted)] leading-relaxed">
                Modernize legacy code into clean, modular, maintainable components with one click.
              </p>
            </div>

            {/* Code Diff Preview */}
            <div className="mt-6 rounded-[var(--orix-radius-control)] bg-[var(--orix-bg)] border border-[var(--orix-border)] p-3.5 font-mono text-xs overflow-x-auto space-y-1">
              <div className="text-[var(--orix-text-muted)]">
                <span className="text-[var(--orix-info)]">const</span>{' '}
                <span className="text-[var(--orix-accent)]">useOptimizedStream</span> = () =&gt; {'{'}
              </div>
              <div className="text-[var(--orix-accent)] pl-4">
                <span className="text-[var(--orix-info)]">return</span> useMemo(() =&gt; ({'{'} cache:{' '}
                <span className="text-[var(--orix-warning)]">true</span> {'}'}), []);
              </div>
              <div className="text-[var(--orix-text-muted)]">{'}'};</div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
