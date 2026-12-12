import { PUBLIC_GATEWAY_PROVIDER_LABEL, type AutoPilotTier } from '~/lib/.server/ai-gateway';
import { ApiError } from '~/lib/.server/api/errors';
import { createServiceRoleSupabaseClient } from '~/lib/.server/supabase/admin';
import { isSupabaseServiceRoleConfigured } from '~/lib/.server/supabase/env';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('billing.turns');

function buildTurnDatabaseError(operation: string, error: { code?: string; message?: string }): ApiError {
  const code = String(error.code ?? '');
  const msg = String(error.message ?? 'Unknown database error');
  const lower = msg.toLowerCase();

  const isMissingSchema =
    code === 'PGRST202' ||
    code === '42883' ||
    code === '42P01' ||
    lower.includes('could not find the function') ||
    lower.includes('does not exist');

  logger.error(
    `Chat turn RPC ${operation} failed (${code || 'unknown'}): ${msg}${
      isMissingSchema ? ' — apply migration 20261208000002_chat_turns.sql to this Supabase project.' : ''
    }`,
  );

  return new ApiError(
    isMissingSchema
      ? 'Chat turn tracking is unavailable because required database migrations have not been applied. Please apply database migrations or contact support.'
      : 'Unable to track chat turns in the database right now. Please try again.',
    {
      status: 503,
      code: isMissingSchema ? 'database_migration_required' : 'billing_unavailable',
      isRetryable: !isMissingSchema,
      provider: PUBLIC_GATEWAY_PROVIDER_LABEL,
    },
  );
}

export const DEFAULT_MAX_CONTINUATIONS_PER_TURN = 40;

/**
 * Default per-turn total token cap (input + output across initial call + continuations).
 * Models use maxOutputTokens=8,192 (or 16,384 on Z.ai) and ~10-25k rolling context per step;
 * 500,000 allows full multi-file builds (~15-30 steps) while capping worst-case DeepSeek margin exposure.
 */
export const DEFAULT_MAX_TOKENS_PER_TURN = 500_000;

export const DEFAULT_TURN_TTL_MINUTES = 30;
export const TURN_BUDGET_EXCEEDED_MESSAGE = "This build reached its step limit. Send 'continue' to keep going.";

export type ChatTurnStatus = 'active' | 'completed' | 'budget_exceeded' | 'failed';

/**
 * Maps a stream outcome to a terminal `chat_turns.status` transition, or `null`
 * when the turn remains `'active'` (e.g., pending client tool calls, server
 * length continuation, or an agent-mode prose stop with unmet criteria and
 * remaining nudges).
 */
export function resolveChatTurnTerminalStatus(params: {
  finishReason?: string | null;
  budgetExceeded?: boolean;
  aborted?: boolean;
  errored?: boolean;
  cancelled?: boolean;
  agentLoopEnabled?: boolean;
  completionMet?: boolean;
  nudgesExhausted?: boolean;
  continuationCapReached?: boolean;
}): Exclude<ChatTurnStatus, 'active'> | null {
  if (params.errored || params.cancelled || params.finishReason === 'error') {
    return 'failed';
  }

  if (params.aborted) {
    return 'completed';
  }

  if (params.budgetExceeded) {
    return 'budget_exceeded';
  }

  if (params.finishReason && params.finishReason !== 'tool-calls' && params.finishReason !== 'length') {
    if (
      params.agentLoopEnabled === false ||
      params.completionMet ||
      params.nudgesExhausted ||
      params.continuationCapReached
    ) {
      return 'completed';
    }

    return null;
  }

  return null;
}

export interface ChatTurnRecord {
  turnId: string;
  userId: string;
  tier: AutoPilotTier;
  creditsCharged: number;
  continuationCount: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCacheHitTokens: number;
  totalCacheMissTokens: number;
  status: ChatTurnStatus;
  createdAt: string;
  expiresAt: string;
}

export type ClaimTurnResult =
  | { outcome: 'claimed'; turn: ChatTurnRecord }
  | { outcome: 'budget_exceeded'; turn: ChatTurnRecord }
  | { outcome: 'invalid' };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function readServerEnvString(key: string, context?: unknown): string | undefined {
  const cfEnv = (context as { cloudflare?: { env?: Record<string, unknown> } } | undefined)?.cloudflare?.env;
  const cfVal = cfEnv && typeof cfEnv[key] === 'string' ? (cfEnv[key] as string) : undefined;
  const procVal = typeof process !== 'undefined' && process.env ? process.env[key] : undefined;

  return cfVal ?? procVal;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) {
    return fallback;
  }

  const parsed = Number.parseInt(raw, 10);

  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function getTurnLimits(context?: unknown): { maxContinuationsPerTurn: number; maxTokensPerTurn: number } {
  const maxContinuationsRaw =
    readServerEnvString('ORIX_MAX_CONTINUATIONS_PER_TURN', context) ??
    readServerEnvString('MAX_CONTINUATIONS_PER_TURN', context);
  const maxTokensRaw =
    readServerEnvString('ORIX_MAX_TOKENS_PER_TURN', context) ?? readServerEnvString('MAX_TOKENS_PER_TURN', context);

  return {
    maxContinuationsPerTurn: parsePositiveInt(maxContinuationsRaw, DEFAULT_MAX_CONTINUATIONS_PER_TURN),
    maxTokensPerTurn: parsePositiveInt(maxTokensRaw, DEFAULT_MAX_TOKENS_PER_TURN),
  };
}

function parseTurnRecord(raw: unknown): ChatTurnRecord | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }

  const row = raw as Record<string, unknown>;

  if (typeof row.turn_id !== 'string' || !row.turn_id) {
    return null;
  }

  const tierNum = Number(row.tier);
  const tier: AutoPilotTier = tierNum === 1 ? 1 : tierNum === 3 ? 3 : 2;
  const statusRaw = String(row.status ?? 'active');

  const status: ChatTurnStatus =
    statusRaw === 'completed' || statusRaw === 'budget_exceeded' || statusRaw === 'failed' ? statusRaw : 'active';

  return {
    turnId: row.turn_id,
    userId: String(row.user_id ?? ''),
    tier,
    creditsCharged: Number(row.credits_charged ?? 0),
    continuationCount: Number(row.continuation_count ?? 0),
    totalInputTokens: Number(row.total_input_tokens ?? 0),
    totalOutputTokens: Number(row.total_output_tokens ?? 0),
    totalCacheHitTokens: Number(row.total_cache_hit_tokens ?? 0),
    totalCacheMissTokens: Number(row.total_cache_miss_tokens ?? 0),
    status,
    createdAt: String(row.created_at ?? ''),
    expiresAt: String(row.expires_at ?? ''),
  };
}

export async function createChatTurn(params: {
  userId: string;
  tier: AutoPilotTier;
  creditsCharged: number;
  context?: unknown;
}): Promise<ChatTurnRecord | null> {
  if (!isSupabaseServiceRoleConfigured(params.context)) {
    return null;
  }

  try {
    const supabase = createServiceRoleSupabaseClient(params.context);

    if (typeof supabase.rpc !== 'function') {
      return null;
    }

    const { data, error } = await supabase.rpc('create_chat_turn', {
      p_user_id: params.userId,
      p_tier: params.tier,
      p_credits_charged: Math.max(0, Number(params.creditsCharged.toFixed(4))),
      p_ttl_minutes: DEFAULT_TURN_TTL_MINUTES,
    });

    if (error) {
      throw buildTurnDatabaseError('create_chat_turn', error);
    }

    return parseTurnRecord(data);
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }

    const message = error instanceof Error ? error.message : String(error);
    logger.error('Unexpected error creating chat turn', message);
    throw buildTurnDatabaseError('create_chat_turn', { message });
  }
}

export async function claimChatTurnContinuation(params: {
  turnId: string | undefined;
  userId: string;
  context?: unknown;
}): Promise<ClaimTurnResult> {
  if (!params.turnId || !UUID_RE.test(params.turnId) || !isSupabaseServiceRoleConfigured(params.context)) {
    return { outcome: 'invalid' };
  }

  const limits = getTurnLimits(params.context);

  try {
    const supabase = createServiceRoleSupabaseClient(params.context);

    if (typeof supabase.rpc !== 'function') {
      return { outcome: 'invalid' };
    }

    const { data: claimedData, error: claimError } = await supabase.rpc('claim_chat_turn_continuation', {
      p_turn_id: params.turnId,
      p_user_id: params.userId,
      p_max_continuations: limits.maxContinuationsPerTurn,
    });

    if (claimError) {
      throw buildTurnDatabaseError('claim_chat_turn_continuation', claimError);
    }

    const claimedTurn = parseTurnRecord(claimedData);

    if (claimedTurn) {
      const totalTokens = claimedTurn.totalInputTokens + claimedTurn.totalOutputTokens;

      if (totalTokens < limits.maxTokensPerTurn) {
        return { outcome: 'claimed', turn: claimedTurn };
      }

      // Token budget was already reached by an earlier step; atomically mark budget_exceeded and stop.
      const { data: exceededData, error: exceedError } = await supabase.rpc('mark_chat_turn_budget_exceeded', {
        p_turn_id: params.turnId,
        p_user_id: params.userId,
        p_max_continuations: limits.maxContinuationsPerTurn,
        p_max_tokens: limits.maxTokensPerTurn,
      });

      if (exceedError) {
        throw buildTurnDatabaseError('mark_chat_turn_budget_exceeded', exceedError);
      }

      return {
        outcome: 'budget_exceeded',
        turn: parseTurnRecord(exceededData) ?? { ...claimedTurn, status: 'budget_exceeded' },
      };
    }

    // Claim returned nothing: either invalid/expired/wrong-user OR an active turn hit its continuation/token budget.
    const { data: exceededData, error: exceedError } = await supabase.rpc('mark_chat_turn_budget_exceeded', {
      p_turn_id: params.turnId,
      p_user_id: params.userId,
      p_max_continuations: limits.maxContinuationsPerTurn,
      p_max_tokens: limits.maxTokensPerTurn,
    });

    if (exceedError) {
      throw buildTurnDatabaseError('mark_chat_turn_budget_exceeded', exceedError);
    }

    const exceededTurn = parseTurnRecord(exceededData);

    if (exceededTurn) {
      return { outcome: 'budget_exceeded', turn: exceededTurn };
    }

    return { outcome: 'invalid' };
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }

    const message = error instanceof Error ? error.message : String(error);
    logger.error('Unexpected error claiming chat turn continuation', message);
    throw buildTurnDatabaseError('claim_chat_turn_continuation', { message });
  }
}

export async function addChatTurnUsage(params: {
  turnId: string | null | undefined;
  userId: string;
  inputTokens: number;
  outputTokens: number;
  cacheHitTokens?: number | null;
  cacheMissTokens?: number | null;
  terminalStatus?: Exclude<ChatTurnStatus, 'active'> | null;
  context?: unknown;
}): Promise<ChatTurnRecord | null> {
  if (!params.turnId || !UUID_RE.test(params.turnId) || !isSupabaseServiceRoleConfigured(params.context)) {
    return null;
  }

  const limits = getTurnLimits(params.context);

  try {
    const supabase = createServiceRoleSupabaseClient(params.context);

    if (typeof supabase.rpc !== 'function') {
      return null;
    }

    const { data, error } = await supabase.rpc('add_chat_turn_usage', {
      p_turn_id: params.turnId,
      p_user_id: params.userId,
      p_input_tokens: Math.max(0, Math.round(params.inputTokens)),
      p_output_tokens: Math.max(0, Math.round(params.outputTokens)),
      p_max_tokens: limits.maxTokensPerTurn,
      p_terminal_status: params.terminalStatus ?? null,
      ...(params.cacheHitTokens !== undefined || params.cacheMissTokens !== undefined
        ? {
            p_cache_hit_tokens:
              typeof params.cacheHitTokens === 'number' && Number.isFinite(params.cacheHitTokens)
                ? Math.max(0, Math.round(params.cacheHitTokens))
                : null,
            p_cache_miss_tokens:
              typeof params.cacheMissTokens === 'number' && Number.isFinite(params.cacheMissTokens)
                ? Math.max(0, Math.round(params.cacheMissTokens))
                : null,
          }
        : {}),
    });

    if (error) {
      logger.warn('add_chat_turn_usage RPC failed', error.message);
      return null;
    }

    return parseTurnRecord(data);
  } catch (error) {
    logger.warn('Failed to add chat turn usage', error instanceof Error ? error.message : String(error));
    return null;
  }
}
