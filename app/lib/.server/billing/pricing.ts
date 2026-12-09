import type { AutoPilotTier, GatewayEndpoint } from '~/lib/.server/ai-gateway';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('billing.pricing');

/**
 * Official DeepSeek pricing documentation (source of truth for USD/1M token rates).
 * Verified on 2026-12-09 from https://api-docs.deepseek.com/quick_start/pricing/
 *
 * Peak hours (official DeepSeek schedule):
 * 01:00 - 04:00 and 06:00 - 10:00 UTC, Monday through Friday, excluding Chinese public holidays.
 * All other hours (including weekends and Chinese public holidays) are off-peak (0.5x peak rates).
 * Note: Chinese public holidays default to the weekday peak schedule conservatively unless overridden.
 */
export const DEEPSEEK_PRICING_SOURCE_URL = 'https://api-docs.deepseek.com/quick_start/pricing/';

export interface TokenRateConfig {
  cacheHitInputPer1M: number;
  cacheMissInputPer1M: number;
  outputPer1M: number;
}

// Verified on 2026-12-09 from https://api-docs.deepseek.com/quick_start/pricing/ (`deepseek-flash` / DeepSeek-V4.1-Flash-1017)
export const DEEPSEEK_FLASH_OFF_PEAK_RATES: Readonly<TokenRateConfig> = {
  cacheHitInputPer1M: 0.003,
  cacheMissInputPer1M: 0.15,
  outputPer1M: 0.6,
};

// Verified on 2026-12-09: peak rates are 2x off-peak ($0.006 cache-hit, $0.30 cache-miss, $1.20 output)
export const DEEPSEEK_FLASH_PEAK_MULTIPLIER = 2;

// Verified on 2026-12-09 from https://api-docs.deepseek.com/quick_start/pricing/ (`deepseek-v4-pro`)
export const DEEPSEEK_PRO_OFF_PEAK_RATES: Readonly<TokenRateConfig> = {
  cacheHitInputPer1M: 0.022,
  cacheMissInputPer1M: 0.66,
  outputPer1M: 1.98,
};

const FALLBACK_PROVIDER_RATES: Record<string, Readonly<TokenRateConfig>> = {
  qwen: { cacheHitInputPer1M: 0.02, cacheMissInputPer1M: 0.05, outputPer1M: 0.2 },
  zai: { cacheHitInputPer1M: 0.08, cacheMissInputPer1M: 0.3, outputPer1M: 1.2 },
  moonshot: { cacheHitInputPer1M: 0.12, cacheMissInputPer1M: 0.5, outputPer1M: 2.0 },
  anthropic: { cacheHitInputPer1M: 0.3, cacheMissInputPer1M: 3.0, outputPer1M: 15.0 },
};

let hasWarnedMissingCacheFields = false;

export function resetMissingCacheFieldWarningForTests(): void {
  hasWarnedMissingCacheFields = false;
}

export function isDeepSeekPeakWindow(now: Date = new Date()): boolean {
  const day = now.getUTCDay();

  // Weekends (0 = Sunday, 6 = Saturday) are always off-peak
  if (day === 0 || day === 6) {
    return false;
  }

  const utcMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();

  // Peak windows: 01:00 - 04:00 UTC ([60, 240)) and 06:00 - 10:00 UTC ([360, 600))
  return (utcMinutes >= 60 && utcMinutes < 240) || (utcMinutes >= 360 && utcMinutes < 600);
}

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

function parseNonNegativeNumber(raw: string | undefined, fallback: number): number {
  if (!raw) {
    return fallback;
  }

  const parsed = Number(raw);

  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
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

  const effectiveInput = uncachedInputTokens + cachedTokens * config.cacheReadDiscountRatio;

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

export function getDeepSeekRateConfig(
  model = 'deepseek-flash',
  now: Date = new Date(),
  context?: unknown,
): TokenRateConfig & { peakMultiplier: number; isPeak: boolean } {
  const normalizedModel = model.toLowerCase();
  const defaults = normalizedModel.includes('pro') ? DEEPSEEK_PRO_OFF_PEAK_RATES : DEEPSEEK_FLASH_OFF_PEAK_RATES;

  const offPeakHit = parseNonNegativeNumber(
    readEnvString('ORIX_DEEPSEEK_OFF_PEAK_CACHE_HIT_PER_1M', context),
    defaults.cacheHitInputPer1M,
  );
  const offPeakMiss = parseNonNegativeNumber(
    readEnvString('ORIX_DEEPSEEK_OFF_PEAK_CACHE_MISS_PER_1M', context),
    defaults.cacheMissInputPer1M,
  );
  const offPeakOutput = parseNonNegativeNumber(
    readEnvString('ORIX_DEEPSEEK_OFF_PEAK_OUTPUT_PER_1M', context),
    defaults.outputPer1M,
  );
  const peakMultiplier = parsePositiveNumber(
    readEnvString('ORIX_DEEPSEEK_PEAK_MULTIPLIER', context),
    DEEPSEEK_FLASH_PEAK_MULTIPLIER,
  );

  const isPeak = isDeepSeekPeakWindow(now);
  const scale = isPeak ? peakMultiplier : 1;

  return {
    cacheHitInputPer1M: offPeakHit * scale,
    cacheMissInputPer1M: offPeakMiss * scale,
    outputPer1M: offPeakOutput * scale,
    peakMultiplier,
    isPeak,
  };
}

/**
 * Computes approximate upstream provider USD token cost for internal margin telemetry
 * stored server-side in `api_audit_logs`. Uses official DeepSeek peak/off-peak cache
 * rates and conservative fallback rates for secondary providers.
 */
export function estimateProviderTokenCostUsd(params: {
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number | null;
  cacheHitTokens?: number | null;
  cacheMissTokens?: number | null;
  now?: Date;
  context?: unknown;
}): number {
  const provider = params.provider.toLowerCase();
  const model = (params.model ?? '').toLowerCase();
  const inTok = Math.max(0, Number(params.inputTokens ?? 0) || 0);
  const outTok = Math.max(0, Number(params.outputTokens ?? 0) || 0);

  const explicitHit =
    typeof params.cacheHitTokens === 'number' && Number.isFinite(params.cacheHitTokens)
      ? params.cacheHitTokens
      : typeof params.cacheReadTokens === 'number' && Number.isFinite(params.cacheReadTokens)
        ? params.cacheReadTokens
        : null;
  const explicitMiss =
    typeof params.cacheMissTokens === 'number' && Number.isFinite(params.cacheMissTokens)
      ? params.cacheMissTokens
      : null;

  let cacheHitTokens = 0;
  let cacheMissTokens = inTok;

  if (explicitHit !== null) {
    cacheHitTokens = Math.min(inTok, Math.max(0, explicitHit));
    cacheMissTokens = explicitMiss !== null ? Math.max(0, explicitMiss) : Math.max(0, inTok - cacheHitTokens);
  } else if (explicitMiss !== null) {
    cacheMissTokens = Math.min(inTok, Math.max(0, explicitMiss));
    cacheHitTokens = Math.max(0, inTok - cacheMissTokens);
  } else if (inTok > 0 && !hasWarnedMissingCacheFields) {
    hasWarnedMissingCacheFields = true;
    logger.warn(
      'Cache token fields missing from provider response; falling back to cache-miss pricing for all input tokens.',
    );
  }

  let rates: TokenRateConfig;

  if (provider.includes('deepseek') || model.includes('deepseek')) {
    rates = getDeepSeekRateConfig(model, params.now ?? new Date(), params.context);
  } else if (provider.includes('qwen') || model.includes('qwen')) {
    rates = FALLBACK_PROVIDER_RATES.qwen;
  } else if (provider.includes('zai') || model.includes('glm')) {
    rates = FALLBACK_PROVIDER_RATES.zai;
  } else if (provider.includes('moonshot') || model.includes('kimi')) {
    rates = FALLBACK_PROVIDER_RATES.moonshot;
  } else if (provider.includes('anthropic') || model.includes('claude')) {
    rates = FALLBACK_PROVIDER_RATES.anthropic;
  } else {
    rates = getDeepSeekRateConfig('deepseek-flash', params.now ?? new Date(), params.context);
  }

  const usd =
    (cacheHitTokens / 1_000_000) * rates.cacheHitInputPer1M +
    (cacheMissTokens / 1_000_000) * rates.cacheMissInputPer1M +
    (outTok / 1_000_000) * rates.outputPer1M;

  return Number(usd.toFixed(6));
}
