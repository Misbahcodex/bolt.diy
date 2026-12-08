import React from 'react';
import { redirect, type LoaderFunctionArgs, type MetaFunction } from 'react-router';
import { getOptionalAuthUser } from '~/lib/.server/auth/session';
import { LandingNavbar } from '~/components/landing/LandingNavbar';
import { LandingHero } from '~/components/landing/LandingHero';
import { LandingLogos } from '~/components/landing/LandingLogos';
import { LandingHowItWorks } from '~/components/landing/LandingHowItWorks';
import { LandingFeatures } from '~/components/landing/LandingFeatures';
import { LandingBento } from '~/components/landing/LandingBento';
import { LandingIntegrations } from '~/components/landing/LandingIntegrations';
import { LandingPricing } from '~/components/landing/LandingPricing';
import { LandingTestimonials } from '~/components/landing/LandingTestimonials';
import { LandingCta } from '~/components/landing/LandingCta';
import { LandingFooter } from '~/components/landing/LandingFooter';

export const meta: MetaFunction = () => [
  { title: 'ORIX Studio — Enhance Your Coding With Smart AI Assistant' },
  {
    name: 'description',
    content:
      'Transform your development workflow with ORIX Studio intelligent code completion, automated refactoring, and instant bug detection. Write better code, faster.',
  },
];

export async function loader({ request, context }: LoaderFunctionArgs) {
  const { user, headers } = await getOptionalAuthUser(request, context);
  headers.set('Cache-Control', 'private, no-store');

  if (user) {
    return redirect('/studio', { headers });
  }

  return Response.json({ authenticated: false }, { headers });
}

export default function LandingRoute() {
  return (
    <div className="orix-landing-canvas min-h-screen flex flex-col selection:bg-[#345B63] selection:text-[#F8FFFE]">
      {/* 1. Header / Navbar */}
      <LandingNavbar />

      {/* Main Page Sections */}
      <main className="flex-1">
        {/* 2. Hero Section */}
        <LandingHero />

        {/* 3. Social Proof / Logos */}
        <LandingLogos />

        {/* 4. How It Works / AI Showcase */}
        <LandingHowItWorks />

        {/* 5. Features Grid */}
        <LandingFeatures />

        {/* 6. Bento Grid Solutions */}
        <LandingBento />

        {/* 7. Integrations & Data Protection Ecosystem */}
        <LandingIntegrations />

        {/* 8. Pricing Plans */}
        <LandingPricing />

        {/* 9. Testimonials & Social Proof */}
        <LandingTestimonials />

        {/* 10. Final Call To Action */}
        <LandingCta />
      </main>

      {/* 11. Footer */}
      <LandingFooter />
    </div>
  );
}
