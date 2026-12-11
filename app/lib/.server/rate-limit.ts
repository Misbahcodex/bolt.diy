import type { GatewayRateLimiter, RateLimitDecision } from '~/lib/.server/ai-gateway/types';
import { ApiError } from '~/lib/.server/api/errors';
import { createServiceRoleSupabaseClient } from '~/lib/.server/supabase/admin';
import { isSupabaseServiceRoleConfigured } from '~/lib/.server/supabase/env';
import {
  consumeSecurityRateLimit,
  hasInjectedSecurityRateLimiter,
  isExplicitDevOrTestMode,
  type SecurityRateLimitResult,
} from '~/lib/security';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('server.rate-limit');

export type RateLimitBackendMode = 'postgres' | 'memory';

function readBackendOverride(serverEnv?: unknown, context?: unknown): string | undefined {
  const cfEnv =
    (context as { cloudflare?: { env?: Record<string, unknown> } } | undefined)?.cloudflare?.env ??
    (serverEnv && typeof serverEnv === 'object' ? (serverEnv as Record<string, unknown>) : undefined);

  const fromCf = cfEnv && typeof cfEnv.ORIX_RATE_LIMIT_BACKEND === 'string' ? cfEnv.ORIX_RATE_LIMIT_BACKEND : undefined;
  const fromProc = typeof process !== 'undefined' ? process.env?.ORIX_RATE_LIMIT_BACKEND : undefined;

  return (fromCf ?? fromProc)?.trim().toLowerCase() || undefined;
}

function asServerContext(serverEnv?: unknown, context?: unknown) {
  if (context) {
    return context;
  }

  if (serverEnv && typeof serverEnv === 'object') {
    if ('cloudflare' in (serverEnv as Record<string, unknown>)) {
      return serverEnv;
    }

    return { cloudflare: { env: serverEnv } };
  }

  return undefined;
}

/**
 * Selects the active rate-limiter backend explicitly:
 * - `ORIX_RATE_LIMIT_BACKEND=memory` forces the in-memory fallback (dev/tests only unless explicit).
 * - `ORIX_RATE_LIMIT_BACKEND=postgres` forces Postgres `consume_rate_limit`.
 * - Otherwise uses `postgres` whenever Supabase service-role credentials are present or in production,
 *   and `memory` only in explicit local dev/test mode without service-role credentials.
 */
export function resolveRateLimitBackend(serverEnv?: unknown, context?: unknown): RateLimitBackendMode {
  const override = readBackendOverride(serverEnv, context);

  if (override === 'memory') {
    return 'memory';
  }

  const effectiveContext = asServerContext(serverEnv, context);

  if (override === 'postgres') {
    return 'postgres';
  }

  if (isSupabaseServiceRoleConfigured(effectiveContext)) {
    return 'postgres';
  }

  if (isExplicitDevOrTestMode(effectiveContext)) {
    return 'memory';
  }

  return 'postgres';
}

interface PostgresRateLimitRow {
  allowed: boolean;
  remaining: number;
  retry_after_seconds: number;
}

async function callConsumeRateLimitRpc(params: {
  key: string;
  windowSeconds: number;
  limit: number;
  serverEnv?: unknown;
  context?: unknown;
}): Promise<PostgresRateLimitRow> {
  const effectiveContext = asServerContext(params.serverEnv, params.context);
  const supabase = createServiceRoleSupabaseClient(effectiveContext);

  const { data, error } = await supabase.rpc('consume_rate_limit', {
    p_key: params.key,
    p_window_seconds: params.windowSeconds,
    p_limit: params.limit,
  });

  if (error) {
    throw new Error(`consume_rate_limit RPC error: ${error.message}`);
  }

  const row = Array.isArray(data)
    ? (data[0] as PostgresRateLimitRow | undefined)
    : (data as PostgresRateLimitRow | null);

  if (!row || typeof row.allowed !== 'boolean') {
    throw new Error('consume_rate_limit RPC returned malformed payload');
  }

  return row;
}

/**
 * Consumes a fixed-window counter via Postgres `consume_rate_limit` or an explicit fallback limiter.
 * AI endpoints pass `failPolicy: 'closed'` (throws 503 with non-charge guarantee before reservation).
 * Non-AI proxy/utility routes pass `failPolicy: 'open'` (logs a warning and allows on DB outage).
 */
export async function consumeDistributedRateLimit(params: {
  key: string;
  limit: number;
  windowMs: number;
  failPolicy: 'closed' | 'open';
  serverEnv?: unknown;
  context?: unknown;
  inMemoryFallback?: GatewayRateLimiter;
}): Promise<RateLimitDecision & { failedOpen?: boolean }> {
  const windowSeconds = Math.max(1, Math.ceil(params.windowMs / 1000));
  const backend = resolveRateLimitBackend(params.serverEnv, params.context);

  if (backend === 'memory' && params.inMemoryFallback) {
    return await params.inMemoryFallback.consume(params.key, params.limit, params.windowMs);
  }

  try {
    const row = await callConsumeRateLimitRpc({
      key: params.key,
      windowSeconds,
      limit: params.limit,
      serverEnv: params.serverEnv,
      context: params.context,
    });

    const retryAfterSec = Math.max(1, Number(row.retry_after_seconds ?? windowSeconds));

    return {
      allowed: row.allowed,
      remaining: Math.max(0, Number(row.remaining ?? 0)),
      resetAt: Date.now() + retryAfterSec * 1000,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);

    if (params.failPolicy === 'open') {
      logger.warn('Postgres rate limiter failed open for non-AI endpoint', JSON.stringify({ key: params.key, reason }));

      return {
        allowed: true,
        remaining: params.limit,
        failedOpen: true,
      };
    }

    logger.error('Postgres rate limiter failed closed for AI endpoint', JSON.stringify({ key: params.key, reason }));

    throw new ApiError(
      'Rate limiting is temporarily unavailable, you were not charged. Please try again in a moment.',
      {
        status: 503,
        code: 'rate_limit_unavailable',
        isRetryable: true,
        provider: 'ORIX AI',
      },
    );
  }
}

/**
 * Shared fail-open rate-limit helper for non-AI API routes (e.g. git-proxy, web-search, bug-report,
 * and post-auth per-user guards). Respects `setSecurityRateLimiter` when injected in tests,
 * otherwise routes explicitly to Postgres `consume_rate_limit` or local-dev memory fallback.
 */
export async function consumeEndpointRateLimit(params: {
  key: string;
  limit: number;
  windowMs: number;
  context?: unknown;
}): Promise<SecurityRateLimitResult> {
  if (hasInjectedSecurityRateLimiter()) {
    return consumeSecurityRateLimit({
      key: params.key,
      limit: params.limit,
      windowMs: params.windowMs,
    });
  }

  const backend = resolveRateLimitBackend(undefined, params.context);

  if (backend === 'memory') {
    return consumeSecurityRateLimit({
      key: params.key,
      limit: params.limit,
      windowMs: params.windowMs,
    });
  }

  const decision = await consumeDistributedRateLimit({
    key: params.key,
    limit: params.limit,
    windowMs: params.windowMs,
    failPolicy: 'open',
    context: params.context,
  });

  return {
    allowed: decision.allowed,
    resetTime: decision.resetAt,
  };
}
