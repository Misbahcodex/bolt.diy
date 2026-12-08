import React from 'react';

const testimonials = [
  {
    name: 'Phillip Donin',
    role: 'Senior Frontend Developer',
    quote: 'ORIX has transformed how I build UI components, with smart hints saving hours and making my code cleaner.',
  },
  {
    name: 'Jaydon Gouse',
    role: 'Senior Frontend Developer',
    quote: 'I used to spend too much time debugging React components — ORIX made that a thing of the past.',
  },
  {
    name: 'Esther Howard',
    role: 'Senior Frontend Developer',
    quote: 'ORIX is like a senior developer reviewing my work in real time with highly accurate, time-saving suggestions.',
  },
  {
    name: 'Robert Fox',
    role: 'Senior Frontend Developer',
    quote: 'Since using ORIX, my code is more consistent and efficient. It’s a must-have tool daily.',
  },
  {
    name: 'Albert Flores',
    role: 'Senior Frontend Developer',
    quote: 'ORIX enables me to write improved, more reusable, and structured code more quickly.',
  },
  {
    name: 'Guy Hawkins',
    role: 'Senior Frontend Developer',
    quote: 'The AI suggestions from ORIX are a game-changer. I get instant feedback that improves both speed and code quality.',
  },
  {
    name: 'Chance Septimus',
    role: 'Senior Frontend Developer',
    quote: 'I can’t imagine working on React projects without ORIX anymore. It’s like pair programming with an expert 24/7.',
  },
  {
    name: 'Kristin Watson',
    role: 'Senior Frontend Developer',
    quote: 'ORIX took my development workflow to another level. Clean, efficient code, and a lot less time wasted on repetitive fixes.',
  },
];

export function LandingTestimonials() {
  return (
    <section id="testimonials" className="relative py-20 sm:py-28 overflow-hidden text-center">
      {/* Downward spotlight */}
      <div className="orix-spotlight-section" />

      <div className="relative z-10 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Eyebrow Badge */}
        <div className="inline-flex items-center justify-center mb-5">
          <div className="orix-landing-badge">
            <span>Illustrative Preview</span>
          </div>
        </div>

        {/* Heading */}
        <h2 className="text-3xl sm:text-4xl md:text-5xl font-bold tracking-tight text-[var(--orix-landing-text-primary)] max-w-3xl mx-auto leading-tight">
          Built for Modern Developer Workflows
        </h2>

        {/* Subtitle */}
        <p className="mt-4 text-base sm:text-lg text-[var(--orix-landing-text-muted)] max-w-2xl mx-auto leading-relaxed">
          Illustrative example workflows showing how developers use ORIX Studio&apos;s workspace, AI Gateway, and live
          previews.
        </p>

        {/* 8 Reviews Grid (4 cols on large, 2 cols on tablet, 1 col on mobile) */}
        <div className="mt-14 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6 text-left">
          {testimonials.map((item) => (
            <div key={item.name} className="orix-landing-card p-6 flex flex-col justify-between group">
              <div>
                {/* 5 Stars */}
                <div className="flex items-center gap-1 text-[var(--orix-rich-teal)] dark:text-[#D4ECDD] text-sm mb-4">
                  {'★★★★★'}
                </div>
                {/* Quote */}
                <p className="text-sm text-[var(--orix-landing-text-secondary)] leading-relaxed italic">
                  &ldquo;{item.quote}&rdquo;
                </p>
              </div>

              {/* Author Info */}
              <div className="mt-6 pt-4 border-t border-[var(--orix-landing-card-border)] flex items-center gap-3">
                <div className="w-9 h-9 rounded-full bg-[var(--orix-landing-subsurface)] border border-[var(--orix-landing-card-border)] flex items-center justify-center text-xs font-bold text-[var(--orix-rich-teal)]">
                  {item.name.split(' ').map(n => n[0]).join('')}
                </div>
                <div>
                  <div className="text-xs font-bold text-[var(--orix-landing-text-primary)] group-hover:text-[var(--orix-rich-teal)] transition-colors">
                    {item.name}
                  </div>
                  <div className="text-[11px] text-[var(--orix-landing-text-muted)]">
                    {item.role}
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
