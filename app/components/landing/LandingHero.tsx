import React, { useState } from 'react';
import { Link } from 'react-router';

type PreviewTab = 'App.tsx' | 'useOrixAi.ts' | 'styles.css';

export function LandingHero() {
  const [activeTab, setActiveTab] = useState<PreviewTab>('App.tsx');
  const [suggestionStatus, setSuggestionStatus] = useState<'pending' | 'accepted' | 'dismissed'>('pending');

  const lineCount =
    activeTab === 'App.tsx' ? (suggestionStatus === 'accepted' ? 14 : 13) : activeTab === 'useOrixAi.ts' ? 11 : 10;

  return (
    <section className="relative pt-16 pb-20 md:pt-24 md:pb-32 overflow-hidden text-center">
      {/* Downward Teal/Jade Atmospheric Spotlight */}
      <div className="orix-spotlight-top" />

      <div className="relative z-10 max-w-5xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Eyebrow Badge */}
        <div className="inline-flex items-center justify-center mb-6">
          <div className="orix-landing-badge">
            <svg
              className="w-3.5 h-3.5 text-[var(--orix-rich-teal)]"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z" />
            </svg>
            <span>AI-Powered Code Assistant</span>
          </div>
        </div>

        {/* Hero Title */}
        <h1 className="text-4xl sm:text-5xl md:text-6xl font-extrabold tracking-tight text-[var(--orix-landing-text-primary)] leading-[1.15] max-w-4xl mx-auto">
          Enhance Your Coding With <br className="hidden sm:inline" />
          <span className="orix-landing-heading-gradient">Smart AI Assistant</span>
        </h1>

        {/* Hero Subtitle */}
        <p className="mt-6 text-base sm:text-lg md:text-xl text-[var(--orix-landing-text-muted)] max-w-2xl mx-auto leading-relaxed font-normal">
          Transform your development workflow with intelligent code completion, automated refactoring, and instant bug
          detection. Write better code, faster.
        </p>

        {/* CTA Buttons */}
        <div className="mt-8 flex flex-col sm:flex-row items-center justify-center gap-4">
          <Link to="/auth/signup" className="orix-landing-btn-primary w-full sm:w-auto !py-3.5 !px-8 !text-sm group">
            <span>Get Started</span>
            <svg
              className="w-4 h-4 group-hover:translate-x-1 transition-transform"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth="2.2"
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 4.5L21 12m0 0l-7.5 7.5M21 12H3" />
            </svg>
          </Link>
          <a href="#how-it-works" className="orix-landing-btn-secondary w-full sm:w-auto !py-3.5 !px-8 !text-sm">
            <span>Learn More</span>
          </a>
        </div>

        {/* Code Editor Preview Window */}
        <div className="mt-14 sm:mt-20 relative max-w-4xl mx-auto text-left">
          {/* Ambient Glow behind editor */}
          <div className="absolute -inset-4 bg-gradient-to-b from-[#345B63]/30 via-[#152D35]/20 to-transparent rounded-2xl filter blur-2xl -z-10" />

          <div className="orix-code-window rounded-[var(--orix-radius-panel)] border border-[var(--orix-border)] shadow-[var(--orix-shadow-lg)]">
            {/* Window Title Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-[var(--orix-panel)] border-b border-[var(--orix-border)] text-xs text-[var(--orix-text-muted)]">
              {/* Window Controls */}
              <div className="flex items-center gap-2 shrink-0">
                <span className="w-3 h-3 rounded-full bg-[var(--orix-error)]/80" />
                <span className="w-3 h-3 rounded-full bg-[var(--orix-warning)]/80" />
                <span className="w-3 h-3 rounded-full bg-[var(--orix-success)]/80" />
              </div>

              {/* Tabs */}
              <div
                className="flex items-center gap-1 overflow-x-auto max-w-full"
                role="tablist"
                aria-label="Editor file preview"
              >
                {(['App.tsx', 'useOrixAi.ts', 'styles.css'] as PreviewTab[]).map((tab) => {
                  const isActive = activeTab === tab;
                  return (
                    <button
                      key={tab}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={() => setActiveTab(tab)}
                      className={`flex items-center gap-2 px-3 py-1 rounded-t font-mono text-xs transition-colors cursor-pointer shrink-0 ${
                        isActive
                          ? 'bg-[var(--orix-raised)] text-[var(--orix-text)] border-t border-x border-b-0 border-[var(--orix-border)]'
                          : 'bg-transparent border-0 text-[var(--orix-text-muted)] hover:text-[var(--orix-text)]'
                      }`}
                    >
                      {tab === 'App.tsx' && <span className="text-[var(--orix-accent)]">⚛</span>}
                      {tab}
                    </button>
                  );
                })}
              </div>

              {/* Status Badge */}
              <div className="flex items-center gap-1.5 text-[11px] font-sans font-medium text-[var(--orix-accent)]">
                <span className="w-2 h-2 rounded-full bg-[var(--orix-accent)] animate-pulse" />
                ORIX Gateway Active
              </div>
            </div>

            {/* Code Body */}
            <div className="p-4 sm:p-6 font-mono text-xs sm:text-sm leading-relaxed overflow-x-auto text-[var(--orix-text)] bg-[var(--orix-bg)]">
              <div className="flex gap-4">
                {/* Line Numbers */}
                <div className="select-none text-[var(--orix-text-muted)] text-right font-mono flex flex-col space-y-1">
                  {Array.from({ length: lineCount }, (_, index) => (
                    <span key={index + 1}>{index + 1}</span>
                  ))}
                </div>

                {/* Code Lines */}
                {activeTab === 'App.tsx' && (
                  <div className="flex-1 space-y-1">
                    <div>
                      <span className="text-[#c678dd]">import</span> <span className="text-[#e5c07b]">React</span>,{' '}
                      {'{'} <span className="text-[#e5c07b]">useMemo</span> {'}'}{' '}
                      <span className="text-[#c678dd]">from</span>{' '}
                      <span className="text-[#98c379]">&apos;react&apos;</span>;
                    </div>
                    <div>
                      <span className="text-[#c678dd]">import</span> {'{'}{' '}
                      <span className="text-[#e5c07b]">useOrixAssistant</span> {'}'}{' '}
                      <span className="text-[#c678dd]">from</span>{' '}
                      <span className="text-[#98c379]">&apos;@orix/ai-gateway&apos;</span>;
                    </div>
                    <div className="text-[#5c6370] italic">{'// Auto-stream intelligent project architecture'}</div>
                    <div>
                      <span className="text-[#c678dd]">export function</span>{' '}
                      <span className="text-[#61afef]">DashboardPipeline</span>() {'{'}
                    </div>
                    <div className="pl-4">
                      <span className="text-[#c678dd]">const</span> {'{'}{' '}
                      <span className="text-[#e06c75]">streamCompletion</span>,{' '}
                      <span className="text-[#e06c75]">autoOptimize</span> {'}'} ={' '}
                      <span className="text-[#61afef]">useOrixAssistant</span>({'{'}
                    </div>
                    <div className="pl-8">
                      <span className="text-[#d19a66]">model</span>:{' '}
                      <span className="text-[#98c379]">&apos;deepseek-flash&apos;</span>,
                    </div>
                    <div className="pl-8">
                      <span className="text-[#d19a66]">fallback</span>:{' '}
                      <span className="text-[#98c379]">&apos;qwen-turbo&apos;</span>,
                    </div>
                    <div className="pl-8">
                      <span className="text-[#d19a66]">temperature</span>: <span className="text-[#d19a66]">0.2</span>
                    </div>
                    <div className="pl-4">{'}'});</div>
                    {suggestionStatus === 'accepted' && (
                      <div className="pl-4 bg-[#345B63]/20 border-l-2 border-[#7DB7B0] px-2 -mx-2 rounded-r">
                        <span className="text-[#c678dd]">const</span>{' '}
                        <span className="text-[#e06c75]">selectorMemo</span> ={' '}
                        <span className="text-[#61afef]">useMemo</span>(() =&gt; ({'{'}{' '}
                        <span className="text-[#d19a66]">cleanMemory</span>:{' '}
                        <span className="text-[#d19a66]">true</span> {'}'}), []);
                      </div>
                    )}
                    <div className="pl-4">
                      <span className="text-[#c678dd]">const</span> <span className="text-[#e06c75]">handleBuild</span>{' '}
                      = <span className="text-[#c678dd]">async</span> () =&gt; {'{'}
                    </div>
                    <div className="pl-8">
                      <span className="text-[#c678dd]">await</span> <span className="text-[#61afef]">autoOptimize</span>
                      (
                      {suggestionStatus === 'accepted' ? (
                        <span className="text-[#e06c75]">selectorMemo</span>
                      ) : (
                        <>
                          {'{'} <span className="text-[#d19a66]">cleanMemory</span>:{' '}
                          <span className="text-[#d19a66]">true</span> {'}'}
                        </>
                      )}
                      );
                    </div>
                    <div className="pl-4">{'}'};</div>
                    <div>{'}'}</div>
                  </div>
                )}

                {activeTab === 'useOrixAi.ts' && (
                  <div className="flex-1 space-y-1">
                    <div>
                      <span className="text-[#c678dd]">import</span> {'{'}{' '}
                      <span className="text-[#e5c07b]">creditStore</span> {'}'}{' '}
                      <span className="text-[#c678dd]">from</span>{' '}
                      <span className="text-[#98c379]">&apos;~/lib/stores/credits&apos;</span>;
                    </div>
                    <div className="text-[#5c6370] italic">{'// Managed gateway client hook'}</div>
                    <div>
                      <span className="text-[#c678dd]">export function</span>{' '}
                      <span className="text-[#61afef]">useOrixAi</span>(
                      <span className="text-[#e06c75]">workspaceId</span>:{' '}
                      <span className="text-[#e5c07b]">string</span>) {'{'}
                    </div>
                    <div className="pl-4">
                      <span className="text-[#c678dd]">const</span> <span className="text-[#e06c75]">route</span> ={' '}
                      <span className="text-[#98c379]">&apos;/api/chat&apos;</span>;
                    </div>
                    <div className="pl-4">
                      <span className="text-[#c678dd]">const</span> <span className="text-[#e06c75]">headers</span> ={' '}
                      {'{'} <span className="text-[#d19a66]">&apos;x-orix-workspace&apos;</span>:{' '}
                      <span className="text-[#e06c75]">workspaceId</span> {'}'};
                    </div>
                    <div className="pl-4">
                      <span className="text-[#c678dd]">return</span> {'{'}
                    </div>
                    <div className="pl-8">
                      <span className="text-[#d19a66]">route</span>,
                    </div>
                    <div className="pl-8">
                      <span className="text-[#d19a66]">headers</span>,
                    </div>
                    <div className="pl-8">
                      <span className="text-[#d19a66]">credits</span>:{' '}
                      <span className="text-[#61afef]">creditStore</span>.<span className="text-[#61afef]">get</span>()
                    </div>
                    <div className="pl-4">{'}'};</div>
                    <div>{'}'}</div>
                  </div>
                )}

                {activeTab === 'styles.css' && (
                  <div className="flex-1 space-y-1">
                    <div className="text-[#5c6370] italic">{'/* ORIX Teal / Jade Atmospheric Surface */'}</div>
                    <div>
                      <span className="text-[#e06c75]">.orix-studio-surface</span> {'{'}
                    </div>
                    <div className="pl-4">
                      <span className="text-[#d19a66]">--orix-deep-azure</span>:{' '}
                      <span className="text-[#98c379]">#112031</span>;
                    </div>
                    <div className="pl-4">
                      <span className="text-[#d19a66]">--orix-rich-teal</span>:{' '}
                      <span className="text-[#98c379]">#345B63</span>;
                    </div>
                    <div className="pl-4">
                      <span className="text-[#d19a66]">--orix-pale-jade</span>:{' '}
                      <span className="text-[#98c379]">#D4ECDD</span>;
                    </div>
                    <div className="pl-4">
                      <span className="text-[#d19a66]">background</span>:{' '}
                      <span className="text-[#61afef]">radial-gradient</span>(
                      <span className="text-[#e06c75]">circle at bottom</span>,{' '}
                      <span className="text-[#98c379]">#345B63</span>, <span className="text-[#98c379]">#112031</span>);
                    </div>
                    <div className="pl-4">
                      <span className="text-[#d19a66]">border-color</span>: <span className="text-[#61afef]">rgba</span>
                      (212, 236, 221, 0.22);
                    </div>
                    <div className="pl-4">
                      <span className="text-[#d19a66]">border-radius</span>:{' '}
                      <span className="text-[#d19a66]">12px</span>;
                    </div>
                    <div>{'}'}</div>
                    <div className="text-[#5c6370] italic">{'/* Responsive grid tokens loaded */'}</div>
                  </div>
                )}
              </div>

              {/* Floating Inline AI Completion / Suggestion Bubble */}
              {suggestionStatus === 'pending' ? (
                <div className="mt-4 pt-3 flex flex-wrap items-center justify-between gap-3 bg-[var(--orix-panel)] rounded-[var(--orix-radius-control)] p-3 border border-[var(--orix-border)] shadow-[var(--orix-shadow-md)]">
                  <div className="flex items-center gap-2.5">
                    <div className="w-5 h-5 rounded-[var(--orix-radius-control)] bg-[var(--orix-accent-soft)] flex items-center justify-center text-[var(--orix-accent)] text-xs">
                      ✦
                    </div>
                    <span className="text-xs sm:text-sm text-[var(--orix-text)] font-sans font-medium">
                      ORIX AI: Suggested 28% latency reduction by memoizing pipeline selectors.
                    </span>
                  </div>
                  <div className="flex items-center gap-2 font-sans text-xs">
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTab('App.tsx');
                        setSuggestionStatus('accepted');
                      }}
                      className="px-2.5 py-1 rounded-[var(--orix-radius-control)] bg-[var(--orix-accent)] hover:bg-[var(--orix-accent-hover)] text-[var(--orix-on-accent)] font-medium transition-colors cursor-pointer"
                    >
                      Accept <span className="text-[10px] opacity-75">Tab</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSuggestionStatus('dismissed')}
                      className="bg-transparent border-0 px-2 py-1 rounded text-[var(--orix-text-muted)] hover:text-[var(--orix-text)] transition-colors cursor-pointer"
                    >
                      Dismiss <span className="text-[10px] opacity-60">Esc</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="mt-4 pt-3 flex flex-wrap items-center justify-between gap-3 bg-[var(--orix-panel)] rounded-[var(--orix-radius-control)] px-3 py-2 border border-[var(--orix-border)] font-sans text-xs">
                  <span className="text-[var(--orix-accent)]">
                    {suggestionStatus === 'accepted'
                      ? '✓ Optimization applied to DashboardPipeline in App.tsx.'
                      : 'AI suggestion dismissed.'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setSuggestionStatus('pending')}
                    className="bg-transparent border-0 text-[var(--orix-accent)] hover:text-[var(--orix-text)] underline underline-offset-2 cursor-pointer"
                  >
                    Restore suggestion
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
