import { RouterContextProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { getBillingReadinessStatus, getConfiguredBillingProviderId, resolveBillingProvider } from './subscriptions';

describe('ORIX Provider-Independent Billing Architecture (S1-15 prep)', () => {
  it('defaults to unconfigured and fails closed with 501 payment_provider_not_selected until provider is approved', () => {
    expect(getConfiguredBillingProviderId()).toBe('unconfigured');
    const readiness = getBillingReadinessStatus();
    expect(readiness.checkoutAvailable).toBe(false);
    expect(readiness.pendingDecision).toBe(true);

    expect(() => resolveBillingProvider()).toThrow(/payment provider/i);

    const paddleContext = Object.assign(new RouterContextProvider(), {
      cloudflare: { env: { ORIX_BILLING_PROVIDER: 'paddle' } },
    });
    expect(getConfiguredBillingProviderId(paddleContext)).toBe('paddle');
    expect(() => resolveBillingProvider(paddleContext)).toThrow(/payment provider/i);
  });
});
