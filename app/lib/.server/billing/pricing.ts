import type { AutoPilotTier, GatewayEndpoint } from '~/lib/.server/ai-gateway';

export const TIER_CREDIT_COSTS: Record<AutoPilotTier, number> = {
  1: 1,
  2: 2,
  3: 5,
};

export interface CreditRateConfig {
  creditsPer1kInputTokens: number;
  creditsPer1kOutputTokens: number;
  cacheReadDiscountRatio: number;
  reserveChatCredits: number;
  reserveLlmCallCredits: number;
  reserveEnhancerCredits: number;
}

function readEnvString(key: string, context?: unknown): string | undefined {
  const cfEnv = (context as { cloudflare?: { env?: Record<string, unknown> } } | undefined)?.cloudflare?.env;
  const cfVal = cfEnv && typeof cfEnv[key] === 'string' ? (cfEnv[key] as string) : undefined;
  const procVal = typeof process !== 'undefined' && process.env ? process.env[key] : undefined;
  return cfVal ?? procVal;
}

function parsePositiveNumber(raw: string | undefined, fallback: number): number {
  if (!raw) {
    return fallback;
  }

  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function roundCredits(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }

  return Number(value.toFixed(4));
}

export function getCreditRateConfig(context?: unknown): CreditRateConfig {
  return {
    creditsPer1kInputTokens: parsePositiveNumber(readEnvString('ORIX_CREDITS_PER_1K_INPUT', context), 0.05),
    creditsPer1kOutputTokens: parsePositiveNumber(readEnvString('ORIX_CREDITS_PER_1K_OUTPUT', context), 0.15),
    cacheReadDiscountRatio: 0.25,
    reserveChatCredits: parsePositiveNumber(readEnvString('ORIX_CREDIT_RESERVE_CHAT', context), 2.5),
    reserveLlmCallCredits: parsePositiveNumber(readEnvString('ORIX_CREDIT_RESERVE_LLMCALL', context), 1.0),
    reserveEnhancerCredits: parsePositiveNumber(readEnvString('ORIX_CREDIT_RESERVE_ENHANCER', context), 0.25),
  };
}

export function estimateReservationCredits(
  endpoint: GatewayEndpoint,
  estimatedPromptChars = 0,
  context?: unknown,
): number {
  const config = getCreditRateConfig(context);

  if (endpoint === '/api/enhancer') {
    return roundCredits(config.reserveEnhancerCredits);
  }

  if (endpoint === '/api/llmcall') {
    return roundCredits(config.reserveLlmCallCredits);
  }

  // Scale chat reservation mildly for large project contexts while staying bounded
  const promptScale = Math.max(0, estimatedPromptChars) / 40_000;
  const raw = Math.min(config.reserveChatCredits * 2, config.reserveChatCredits + promptScale);
  return roundCredits(Math.max(0.01, raw));
}

export function calculateCreditsFromTokenUsage(
  usage: {
    inputTokens?: number | null;
    outputTokens?: number | null;
    cacheReadTokens?: number | null;
    totalTokens?: number | null;
  },
  context?: unknown,
): number {
  const config = getCreditRateConfig(context);
  const inputTokens = Math.max(0, Number(usage.inputTokens ?? 0) || 0);
  const outputTokens = Math.max(0, Number(usage.outputTokens ?? 0) || 0);
  const cachedTokens = Math.min(inputTokens, Math.max(0, Number(usage.cacheReadTokens ?? 0) || 0));
  const uncachedInputTokens = Math.max(0, inputTokens - cachedTokens);

  const totalTokens = Math.max(0, Number(usage.totalTokens ?? inputTokens + outputTokens) || 0);

  if (totalTokens === 0 && inputTokens === 0 && outputTokens === 0) {
    return 0;
  }

  const effectiveInput =
    uncachedInputTokens + cachedTokens * config.cacheReadDiscountRatio;
  const inputCost = (effectiveInput / 1000) * config.creditsPer1kInputTokens;
  const outputCost = (outputTokens / 1000) * config.creditsPer1kOutputTokens;

  // Fallback if only totalTokens was reported without split
  const fallbackCost =
    inputTokens === 0 && outputTokens === 0 && totalTokens > 0
      ? (totalTokens / 1000) * config.creditsPer1kOutputTokens
      : 0;

  const computed = roundCredits(inputCost + outputCost + fallbackCost);
  return computed > 0 ? computed : 0.0001;
}

export function getTierCreditCost(tier: AutoPilotTier, context?: unknown): number {
  const configured = parsePositiveNumber(readEnvString(`ORIX_TIER_${tier}_CREDITS`, context), TIER_CREDIT_COSTS[tier]);
  return roundCredits(configured);
}

/**
 * Computes approximate upstream provider USD token cost for internal margin telemetry
 * stored server-side in `api_audit_logs`. Uses conservative published USD/1M token rates.
 */
export function estimateProviderTokenCostUsd(params: {
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
}): number {
  const provider = params.provider.toLowerCase();
  const inTok = Math.max(0, params.inputTokens || 0);
  const outTok = Math.max(0, params.outputTokens || 0);
  const cacheTok = Math.min(inTok, Math.max(0, params.cacheReadTokens || 0));
  const uncachedInTok = Math.max(0, inTok - cacheTok);

  // USD per 1M tokens: [uncachedInput, cachedInput, output]
  let rates: [number, number, number] = [0.27, 0.07, 1.1];
  if (provider.includes('qwen')) {
    rates = [0.05, 0.02, 0.2];
  } else if (provider.includes('zai') || provider.includes('glm')) {
    rates = [0.3, 0.08, 1.2];
  } else if (provider.includes('moonshot') || provider.includes('kimi')) {
    rates = [0.5, 0.12, 2.0];
  } else if (provider.includes('anthropic') || provider.includes('claude')) {
    rates = [3.0, 0.3, 15.0];
  }

  const usd =
    (uncachedInTok / 1_000_000) * rates[0] +
    (cacheTok / 1_000_000) * rates[1] +
    (outTok / 1_000_000) * rates[2];

  return Number(usd.toFixed(6));
}
