import type { GatewayUsageMetadata } from './types';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('ai-gateway.usage');

export type GatewayUsageListener = (metadata: GatewayUsageMetadata) => void;

const listeners = new Set<GatewayUsageListener>();

/**
 * Subscribe to completed gateway execution telemetry.
 * Designed for S1-09 (`api_audit_logs` + `settle_credit_reservation`) integration
 * without coupling billing persistence into S1-08.
 */
export function subscribeGatewayUsage(listener: GatewayUsageListener): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

export function recordGatewayUsage(metadata: GatewayUsageMetadata): GatewayUsageMetadata {
  /*
   * Never log user prompts, code artifacts, cookies, or provider credentials.
   * Only numeric usage counts, timings, route metadata, and authenticated userId are recorded.
   */
  logger.info(
    'Gateway request completed',
    JSON.stringify({
      requestId: metadata.requestId,
      userId: metadata.userId,
      endpoint: metadata.endpoint,
      provider: metadata.provider,
      model: metadata.model,
      inputTokens: metadata.inputTokens,
      outputTokens: metadata.outputTokens,
      totalTokens: metadata.totalTokens,
      cacheReadTokens: metadata.cacheReadTokens,
      durationMs: metadata.durationMs,
      status: metadata.status,
      fallbackUsed: metadata.fallbackUsed,
      primaryErrorCategory: metadata.primaryErrorCategory,
    }),
  );

  for (const listener of listeners) {
    try {
      listener(metadata);
    } catch (error) {
      logger.warn('Gateway usage listener error', error instanceof Error ? error.message : String(error));
    }
  }

  return metadata;
}

export function extractTokenUsageFromResult(
  usage: unknown,
  providerMetadata?: unknown,
): {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  cacheReadTokens: number | null;
  cacheMissTokens: number | null;
} {
  if (!usage || typeof usage !== 'object') {
    return {
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
      cacheReadTokens: null,
      cacheMissTokens: null,
    };
  }

  const record = usage as {
    inputTokens?: unknown;
    outputTokens?: unknown;
    totalTokens?: unknown;
    promptTokens?: unknown;
    completionTokens?: unknown;
    cachedInputTokens?: unknown;
    inputTokenDetails?: { cacheReadTokens?: unknown; noCacheTokens?: unknown };
    raw?: unknown;
  };

  const readNumeric = (value: unknown): number | null => {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
      return value;
    }

    if (value && typeof value === 'object' && 'total' in value) {
      const total = (value as { total?: unknown }).total;
      return typeof total === 'number' && Number.isFinite(total) && total >= 0 ? total : null;
    }

    return null;
  };

  const inputTokens = readNumeric(record.inputTokens) ?? readNumeric(record.promptTokens);
  const outputTokens = readNumeric(record.outputTokens) ?? readNumeric(record.completionTokens);
  const rawTotal = readNumeric(record.totalTokens);

  const totalTokens =
    rawTotal !== null ? rawTotal : inputTokens !== null && outputTokens !== null ? inputTokens + outputTokens : null;

  const deepseekMeta =
    providerMetadata &&
    typeof providerMetadata === 'object' &&
    'deepseek' in providerMetadata &&
    (providerMetadata as { deepseek?: unknown }).deepseek &&
    typeof (providerMetadata as { deepseek?: unknown }).deepseek === 'object'
      ? ((providerMetadata as { deepseek?: Record<string, unknown> }).deepseek ?? null)
      : null;

  const metaCacheHit = readNumeric(deepseekMeta?.promptCacheHitTokens);
  const metaCacheMiss = readNumeric(deepseekMeta?.promptCacheMissTokens);

  const rawObj = record.raw && typeof record.raw === 'object' ? (record.raw as Record<string, unknown>) : null;

  const rawPromptTokensDetails =
    rawObj?.prompt_tokens_details && typeof rawObj.prompt_tokens_details === 'object'
      ? (rawObj.prompt_tokens_details as Record<string, unknown>)
      : null;

  const rawCacheHit =
    readNumeric(rawObj?.prompt_cache_hit_tokens) ??
    readNumeric(rawPromptTokensDetails?.cached_tokens) ??
    readNumeric(rawObj?.cache_read_input_tokens);

  const rawCacheMiss = readNumeric(rawObj?.prompt_cache_miss_tokens);

  let cacheReadTokens: number | null = null;
  let cacheMissTokens: number | null = null;

  if (metaCacheHit !== null || rawCacheHit !== null) {
    cacheReadTokens = metaCacheHit ?? rawCacheHit;

    const explicitMiss = metaCacheMiss ?? rawCacheMiss ?? readNumeric(record.inputTokenDetails?.noCacheTokens);
    cacheMissTokens =
      explicitMiss !== null
        ? explicitMiss
        : inputTokens !== null
          ? Math.max(0, inputTokens - (cacheReadTokens ?? 0))
          : null;
  } else if (rawObj !== null) {
    // @ai-sdk/deepseek defaults `cacheRead` to 0 even when raw usage has no cache fields; treat as missing.
    cacheReadTokens = null;
    cacheMissTokens = null;
  } else {
    if (typeof record.cachedInputTokens === 'number' && Number.isFinite(record.cachedInputTokens)) {
      cacheReadTokens = record.cachedInputTokens;
    } else if (
      record.inputTokenDetails &&
      typeof record.inputTokenDetails.cacheReadTokens === 'number' &&
      Number.isFinite(record.inputTokenDetails.cacheReadTokens)
    ) {
      cacheReadTokens = record.inputTokenDetails.cacheReadTokens;
    } else if (record.inputTokens && typeof record.inputTokens === 'object' && 'cacheRead' in record.inputTokens) {
      const nested = (record.inputTokens as { cacheRead?: unknown }).cacheRead;

      if (typeof nested === 'number' && Number.isFinite(nested)) {
        cacheReadTokens = nested;
      }
    }

    if (cacheReadTokens !== null) {
      const noCache = readNumeric(record.inputTokenDetails?.noCacheTokens);
      cacheMissTokens =
        noCache !== null ? noCache : inputTokens !== null ? Math.max(0, inputTokens - cacheReadTokens) : null;
    }
  }

  return {
    inputTokens,
    outputTokens,
    totalTokens,
    cacheReadTokens,
    cacheMissTokens,
  };
}

/**
 * Extracts aggregated token & cache metrics from an AI SDK `onEnd` / `onFinish` event.
 * Multi-step runs strip `totalUsage.raw` when summing steps, so summing per-step
 * `extractTokenUsageFromResult(step.usage, step.providerMetadata)` preserves cache hits/misses.
 */
export function extractGatewayEndUsage(event: {
  usage?: unknown;
  totalUsage?: unknown;
  providerMetadata?: unknown;
  steps?: Array<{ usage?: unknown; providerMetadata?: unknown }>;
}): ReturnType<typeof extractTokenUsageFromResult> {
  const aggregate = extractTokenUsageFromResult(event.totalUsage ?? event.usage, event.providerMetadata);

  if (!Array.isArray(event.steps) || event.steps.length === 0) {
    return aggregate;
  }

  let inputSum = 0;
  let outputSum = 0;
  let totalSum = 0;
  let cacheHitSum = 0;
  let cacheMissSum = 0;
  let anyInput = false;
  let anyOutput = false;
  let anyTotal = false;
  let anyCacheHit = false;
  let anyCacheMiss = false;

  for (const step of event.steps) {
    const stepUsage = extractTokenUsageFromResult(step.usage, step.providerMetadata);

    if (stepUsage.inputTokens !== null) {
      anyInput = true;
      inputSum += stepUsage.inputTokens;
    }

    if (stepUsage.outputTokens !== null) {
      anyOutput = true;
      outputSum += stepUsage.outputTokens;
    }

    if (stepUsage.totalTokens !== null) {
      anyTotal = true;
      totalSum += stepUsage.totalTokens;
    }

    if (stepUsage.cacheReadTokens !== null) {
      anyCacheHit = true;
      cacheHitSum += stepUsage.cacheReadTokens;
    }

    if (stepUsage.cacheMissTokens !== null) {
      anyCacheMiss = true;
      cacheMissSum += stepUsage.cacheMissTokens;
    } else if (stepUsage.cacheReadTokens !== null && stepUsage.inputTokens !== null) {
      anyCacheMiss = true;
      cacheMissSum += Math.max(0, stepUsage.inputTokens - stepUsage.cacheReadTokens);
    }
  }

  const inputTokens = aggregate.inputTokens ?? (anyInput ? inputSum : null);
  const outputTokens = aggregate.outputTokens ?? (anyOutput ? outputSum : null);
  const totalTokens = aggregate.totalTokens ?? (anyTotal ? totalSum : null);

  if (!anyCacheHit && !anyCacheMiss) {
    return {
      ...aggregate,
      inputTokens,
      outputTokens,
      totalTokens,
    };
  }

  const cacheReadTokens = anyCacheHit ? cacheHitSum : aggregate.cacheReadTokens;

  const cacheMissTokens = anyCacheMiss
    ? cacheMissSum
    : (aggregate.cacheMissTokens ??
      (cacheReadTokens !== null && inputTokens !== null ? Math.max(0, inputTokens - cacheReadTokens) : null));

  return {
    inputTokens,
    outputTokens,
    totalTokens,
    cacheReadTokens,
    cacheMissTokens,
  };
}
