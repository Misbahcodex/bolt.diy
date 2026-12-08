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

export function extractTokenUsageFromResult(usage: unknown): {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  cacheReadTokens: number | null;
} {
  if (!usage || typeof usage !== 'object') {
    return {
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
      cacheReadTokens: null,
    };
  }

  const record = usage as {
    inputTokens?: unknown;
    outputTokens?: unknown;
    totalTokens?: unknown;
    promptTokens?: unknown;
    completionTokens?: unknown;
    cachedInputTokens?: unknown;
    inputTokenDetails?: { cacheReadTokens?: unknown };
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
    rawTotal !== null
      ? rawTotal
      : inputTokens !== null && outputTokens !== null
        ? inputTokens + outputTokens
        : null;

  let cacheReadTokens: number | null = null;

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

  return {
    inputTokens,
    outputTokens,
    totalTokens,
    cacheReadTokens,
  };
}
