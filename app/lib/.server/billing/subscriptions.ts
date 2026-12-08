import { ApiError } from '~/lib/.server/api/errors';

export type BillingProviderId = 'unconfigured' | 'paddle' | 'lemonsqueezy' | 'stripe';

export type PlanTierId = 'free' | 'pro' | 'enterprise';

export interface BillingCheckoutRequest {
  userId: string;
  email: string;
  planTier: Exclude<PlanTierId, 'free'>;
  billingCycle: 'monthly' | 'yearly';
  returnUrl: string;
}

export interface BillingCheckoutSession {
  provider: BillingProviderId;
  checkoutUrl: string;
  sessionId: string;
}

export interface BillingWebhookVerificationResult {
  valid: boolean;
  eventId?: string;
  eventType?: string;
  userId?: string;
  planTier?: PlanTierId;
  status?: 'active' | 'past_due' | 'canceled';
}

export interface BillingProvider {
  readonly providerId: Exclude<BillingProviderId, 'unconfigured'>;
  createCheckoutSession(input: BillingCheckoutRequest): Promise<BillingCheckoutSession>;
  createPortalSession(userId: string, returnUrl: string): Promise<{ url: string }>;
  verifyAndParseWebhook(rawBody: string, signatureHeader: string | null): Promise<BillingWebhookVerificationResult>;
}

const registeredBillingProviders = new Map<Exclude<BillingProviderId, 'unconfigured'>, BillingProvider>();

function readEnvFlag(key: string, context?: unknown): string | undefined {
  const cfEnv = (context as { cloudflare?: { env?: Record<string, unknown> } } | undefined)?.cloudflare?.env;
  const cfVal = cfEnv && typeof cfEnv[key] === 'string' ? (cfEnv[key] as string) : undefined;
  const procVal = typeof process !== 'undefined' && process.env ? process.env[key] : undefined;
  return cfVal ?? procVal;
}

export function registerBillingProvider(provider: BillingProvider): void {
  registeredBillingProviders.set(provider.providerId, provider);
}

export function getConfiguredBillingProviderId(context?: unknown): BillingProviderId {
  const raw = readEnvFlag('ORIX_BILLING_PROVIDER', context)?.trim().toLowerCase();
  if (raw === 'paddle' || raw === 'lemonsqueezy' || raw === 'stripe') {
    return raw;
  }
  return 'unconfigured';
}

export function getBillingReadinessStatus(context?: unknown): {
  provider: BillingProviderId;
  checkoutAvailable: boolean;
  pendingDecision: boolean;
  reason: string;
} {
  const provider = getConfiguredBillingProviderId(context);
  if (provider === 'unconfigured' || !registeredBillingProviders.has(provider)) {
    return {
      provider,
      checkoutAvailable: false,
      pendingDecision: true,
      reason:
        'BLOCKED — PRODUCT DECISION REQUIRED: Payment provider (Paddle / LemonSqueezy / Stripe) and final subscription pricing/schema have not been approved.',
    };
  }

  return {
    provider,
    checkoutAvailable: true,
    pendingDecision: false,
    reason: `Billing provider "${provider}" is registered and active.`,
  };
}

export function resolveBillingProvider(context?: unknown): BillingProvider {
  const providerId = getConfiguredBillingProviderId(context);
  if (providerId === 'unconfigured' || !registeredBillingProviders.has(providerId)) {
    throw new ApiError(
      'Paid subscription billing is not yet active. Select and configure an approved payment provider (Paddle, LemonSqueezy, or Stripe).',
      { status: 501, code: 'payment_provider_not_selected', isRetryable: false },
    );
  }

  return registeredBillingProviders.get(providerId)!;
}
