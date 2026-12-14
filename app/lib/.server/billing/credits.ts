import {
  calculateCreditsFromTokenUsage,
  estimateProviderTokenCostUsd,
  estimateReservationCredits,
  getTierCreditCost,
  roundCredits,
} from './pricing';
import type { AutoPilotClassifierUsage, AutoPilotTier, GatewayEndpoint, PlanTier } from '~/lib/.server/ai-gateway';
import { PUBLIC_GATEWAY_PROVIDER_LABEL } from '~/lib/.server/ai-gateway';
import { ApiError } from '~/lib/.server/api/errors';
import { createServiceRoleSupabaseClient } from '~/lib/.server/supabase/admin';
import { isSupabaseServiceRoleConfigured } from '~/lib/.server/supabase/env';
import { getTrustedClientIP } from '~/lib/security';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('billing.credits');

/**
 * Reservation lifetime derived from maximum single-request duration:
 * MAX_RESPONSE_SEGMENTS (3) * DEFAULT_ATTEMPT_LIMITS.attemptMs (5m) = 15m (matching streamText totalMs),
 * plus a 5-minute safety margin = 20 minutes.
 */
export const CREDIT_RESERVATION_TTL_MINUTES = 20;
export const CREDIT_RESERVATION_SWEEP_GRACE_SECONDS = 60;

export type TurnEndReason =
  | 'stop'
  | 'length'
  | 'tool-calls'
  | 'content-filter'
  | 'other'
  | 'unknown'
  | 'error'
  | 'aborted'
  | 'throw'
  | (string & {})
  | null
  | undefined;

export interface TurnSettlementDecisionInput {
  mainOutputTokens: number;
  streamedOutputTokens?: number;
  streamedOutputObserved?: boolean;
  endReason: TurnEndReason;
  userAborted: boolean;
}

export interface TurnSettlementDecision {
  action: 'settle' | 'cancel';
  refundReason?: string;
}

/**
 * Pure policy decision for whether a turn/request should charge (settle) or refund (cancel).
 * Context-optimization and classifier calls are telemetry-only and never contribute to mainOutputTokens.
 * Streamed main-model delta tokens/chunks prevent abort-before-final-usage bypasses.
 */
export function decideTurnSettlement(input: TurnSettlementDecisionInput): TurnSettlementDecision {
  const finalOutput = Math.max(0, Number(input.mainOutputTokens) || 0);
  const streamedOutput = Math.max(0, Number(input.streamedOutputTokens) || 0, input.streamedOutputObserved ? 1 : 0);
  const mainOutput = Math.max(finalOutput, streamedOutput);
  const endReason = typeof input.endReason === 'string' ? input.endReason.toLowerCase() : input.endReason;

  if (endReason === 'throw') {
    return { action: 'cancel', refundReason: 'request_error' };
  }

  if (endReason === 'error') {
    return {
      action: 'cancel',
      refundReason: mainOutput > 0 ? 'mid_stream_error' : 'pre_stream_error',
    };
  }

  const aborted = Boolean(input.userAborted) || endReason === 'aborted';

  if (aborted) {
    return mainOutput > 0 ? { action: 'settle' } : { action: 'cancel', refundReason: 'aborted_before_output' };
  }

  if (mainOutput <= 0) {
    return { action: 'cancel', refundReason: 'zero_main_output' };
  }

  return { action: 'settle' };
}

export interface CreditAccountSummary {
  id: string;
  userId: string;
  balance: number;
  reservedBalance: number;
  lifetimeGranted: number;
  lifetimeSpent: number;
  lastRefillAt: string | null;
  updatedAt: string;
}

export interface CreditTransactionEntry {
  id: string;
  amount: number;
  balanceAfter: number;
  transactionType: string;
  description: string | null;
  createdAt: string;
}

export interface CreditUsageLogEntry {
  id: string;
  endpoint: string;
  provider: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  creditsCharged: number;
  durationMs: number | null;
  statusCode: number;
  createdAt: string;
}

export interface UserCreditsPayload {
  configured: boolean;
  planTier: PlanTier;
  account: CreditAccountSummary | null;
  transactions: CreditTransactionEntry[];
  usageLogs: CreditUsageLogEntry[];
}

export interface CreditReservation {
  reservationId: string;
  accountId: string;
  userId: string;
  amountReserved: number;
  availableBalance: number;
  reservedBalance: number;
  expiresAt: string;
  idempotencyKey: string;
}

export interface CreditSettlementResult {
  status: string;
  reservationId: string;
  amountReserved: number;
  amountSettled: number;
  amountRefunded: number;
  availableBalance: number;
  reservedBalance: number;
}

export interface CreditCancellationResult {
  status: string;
  reservationId: string;
  amountReserved: number;
  amountRefunded: number;
  availableBalance: number;
  reservedBalance: number;
}

export interface CreditReservationSession {
  readonly active: boolean;
  readonly reservation: CreditReservation | null;
  readonly settled: boolean;
  readonly cancelled: boolean;
  readonly mainOutputTokens: number;
  readonly streamedOutputObserved: boolean;
  readonly streamedOutputTokens: number;
  setTurnId: (turnId: string | null | undefined) => void;
  recordStreamedOutputChunk: (chunk: unknown) => void;
  addUsage: (usage: {
    inputTokens?: number | null;
    outputTokens?: number | null;
    cacheReadTokens?: number | null;
    cacheMissTokens?: number | null;
    totalTokens?: number | null;
    provider?: string;
    model?: string;
    telemetryOnly?: boolean;
  }) => void;
  settle: (statusCode?: number) => Promise<CreditSettlementResult | null>;
  cancel: (
    reason: string,
    statusCode?: number,
    errorCode?: string,
    internalErrorDetails?: string,
    refundReason?: string,
  ) => Promise<void>;
  finalizeOnStreamEnd: (wasAborted?: boolean, endReason?: TurnEndReason) => Promise<CreditSettlementResult | null>;
}

function readEnvFlag(key: string, context?: unknown): string | undefined {
  const cfEnv = (context as { cloudflare?: { env?: Record<string, unknown> } } | undefined)?.cloudflare?.env;
  const cfVal = cfEnv && typeof cfEnv[key] === 'string' ? (cfEnv[key] as string) : undefined;
  const procVal = typeof process !== 'undefined' && process.env ? process.env[key] : undefined;

  return cfVal ?? procVal;
}

export function shouldEnforceCredits(context?: unknown): boolean {
  const explicitFlag = readEnvFlag('ORIX_ENFORCE_CREDITS', context);

  if (explicitFlag === 'true') {
    return true;
  }

  if (explicitFlag === 'false') {
    return false;
  }

  if (isSupabaseServiceRoleConfigured(context)) {
    return true;
  }

  return typeof process !== 'undefined' && process.env?.NODE_ENV === 'production';
}

function mapReserveRpcError(message: string): ApiError {
  const lower = message.toLowerCase();

  if (
    lower.includes('insufficient credits') ||
    lower.includes('insufficient available credits') ||
    lower.includes('credit account not found')
  ) {
    return new ApiError('Insufficient ORIX credits remaining. Review your credit balance or plan to continue.', {
      status: 402,
      code: 'insufficient_credits',
      isRetryable: false,
      provider: PUBLIC_GATEWAY_PROVIDER_LABEL,
    });
  }

  if (lower.includes('idempotency conflict')) {
    return new ApiError('Duplicate request idempotency conflict. Please submit a new request.', {
      status: 409,
      code: 'idempotency_conflict',
      isRetryable: false,
      provider: PUBLIC_GATEWAY_PROVIDER_LABEL,
    });
  }

  if (lower.includes('tenant authorization mismatch')) {
    return new ApiError('Authorization mismatch while accessing credit account.', {
      status: 403,
      code: 'forbidden',
      isRetryable: false,
      provider: PUBLIC_GATEWAY_PROVIDER_LABEL,
    });
  }

  return new ApiError('Unable to verify account credit balance right now.', {
    status: 503,
    code: 'billing_unavailable',
    isRetryable: true,
    provider: PUBLIC_GATEWAY_PROVIDER_LABEL,
  });
}

function getServiceClientOrThrow(context?: unknown) {
  try {
    return createServiceRoleSupabaseClient(context);
  } catch (error) {
    throw new ApiError('Credit billing database is not configured.', {
      status: 503,
      code: 'billing_unavailable',
      isRetryable: true,
      provider: PUBLIC_GATEWAY_PROVIDER_LABEL,
      cause: error,
    });
  }
}

function isMissingProvisioningRpcError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) {
    return false;
  }

  const code = String(error.code ?? '');
  const msg = String(error.message ?? '').toLowerCase();

  return (
    code === '42883' ||
    code === 'PGRST202' ||
    msg.includes('ensure_user_account_and_credits') ||
    msg.includes('could not find the function')
  );
}

const DEFAULT_STARTING_CREDITS = 100;

async function ensureCreditAccountRow(
  supabase: ReturnType<typeof createServiceRoleSupabaseClient>,
  userId: string,
): Promise<Record<string, unknown> | null> {
  // Prefer the atomic PostgreSQL SECURITY DEFINER RPC when migration 20261208000001 is applied
  if (typeof supabase.rpc === 'function') {
    const { data: rpcData, error: rpcError } = await supabase.rpc('ensure_user_account_and_credits', {
      p_user_id: userId,
    });

    if (!rpcError && rpcData && typeof rpcData === 'object' && (rpcData as Record<string, unknown>).id) {
      return rpcData as Record<string, unknown>;
    }

    if (rpcError && !isMissingProvisioningRpcError(rpcError)) {
      logger.warn('ensure_user_account_and_credits RPC failed', rpcError.message);
      return null;
    }
  }

  // Fallback for existing pre-migration auth.users accounts before migration 20261208000001 is pushed
  try {
    const adminApi = (
      supabase as unknown as {
        auth?: {
          admin?: {
            getUserById?: (id: string) => Promise<{
              data?: { user?: { id: string; email?: string; user_metadata?: Record<string, unknown> } | null };
              error?: { message?: string } | null;
            }>;
          };
        };
      }
    ).auth?.admin;

    if (!adminApi?.getUserById) {
      return null;
    }

    const { data: userRes, error: userErr } = await adminApi.getUserById(userId);
    const authUser = userRes?.user;

    if (userErr || !authUser?.email) {
      return null;
    }

    const meta = authUser.user_metadata ?? {};

    const rawFullName =
      typeof meta.full_name === 'string' && meta.full_name.trim()
        ? meta.full_name.trim()
        : typeof meta.name === 'string' && meta.name.trim()
          ? meta.name.trim()
          : authUser.email.split('@')[0];
    const avatarUrl =
      typeof meta.avatar_url === 'string' && meta.avatar_url.trim()
        ? meta.avatar_url.trim()
        : '/avatars/default-avatar.svg';

    const country = typeof meta.country === 'string' && meta.country.trim() ? meta.country.trim() : 'PK';

    const { error: profileUpsertError } = await supabase.from('profiles').upsert(
      {
        id: userId,
        email: authUser.email,
        full_name: rawFullName,
        avatar_url: avatarUrl,
        country,
        plan_tier: 'free',
      },
      { onConflict: 'id', ignoreDuplicates: true },
    );

    if (profileUpsertError) {
      logger.error('Fallback profile provisioning failed', profileUpsertError.message);
      throw new ApiError('Unable to provision user profile for billing right now.', {
        status: 503,
        code: 'billing_unavailable',
        isRetryable: true,
        provider: PUBLIC_GATEWAY_PROVIDER_LABEL,
      });
    }

    const { error: accountUpsertError } = await supabase.from('credit_accounts').upsert(
      {
        user_id: userId,
        balance: DEFAULT_STARTING_CREDITS,
        lifetime_granted: DEFAULT_STARTING_CREDITS,
      },
      { onConflict: 'user_id', ignoreDuplicates: true },
    );

    if (accountUpsertError) {
      logger.error('Fallback credit_accounts provisioning failed', accountUpsertError.message);
      throw new ApiError('Unable to provision credit account right now.', {
        status: 503,
        code: 'billing_unavailable',
        isRetryable: true,
        provider: PUBLIC_GATEWAY_PROVIDER_LABEL,
      });
    }

    const { data: ensuredAccount, error: selectAccountError } = await supabase
      .from('credit_accounts')
      .select('id, user_id, balance, reserved_balance, lifetime_granted, lifetime_spent, last_refill_at, updated_at')
      .eq('user_id', userId)
      .maybeSingle();

    if (selectAccountError || !ensuredAccount?.id) {
      if (selectAccountError) {
        logger.error('Fallback credit_accounts lookup failed', selectAccountError.message);
      }

      return null;
    }

    const { error: welcomeTxError } = await supabase.from('credit_transactions').upsert(
      {
        account_id: ensuredAccount.id,
        amount: DEFAULT_STARTING_CREDITS,
        balance_after: DEFAULT_STARTING_CREDITS,
        transaction_type: 'bonus',
        idempotency_key: `welcome_bonus_${userId}`,
        description: 'Initial Free Starting Credits',
      },
      { onConflict: 'account_id,idempotency_key', ignoreDuplicates: true },
    );

    if (welcomeTxError) {
      logger.error('Fallback welcome bonus ledger insert failed', welcomeTxError.message);
      throw new ApiError('Unable to record welcome bonus credit transaction right now.', {
        status: 503,
        code: 'billing_unavailable',
        isRetryable: true,
        provider: PUBLIC_GATEWAY_PROVIDER_LABEL,
      });
    }

    return ensuredAccount as Record<string, unknown>;
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }

    logger.warn('Fallback credit account provisioning failed', error instanceof Error ? error.message : String(error));

    return null;
  }
}

function normalizePlanTier(raw: unknown): PlanTier {
  if (raw === 'pro' || raw === 'enterprise') {
    return raw;
  }

  return 'free';
}

export async function getUserPlanTier(userId: string, context?: unknown): Promise<PlanTier> {
  if (!isSupabaseServiceRoleConfigured(context)) {
    return 'free';
  }

  try {
    const supabase = createServiceRoleSupabaseClient(context);

    const { data, error } = await supabase.from('profiles').select('plan_tier').eq('id', userId).maybeSingle();

    if (error || !data) {
      return 'free';
    }

    return normalizePlanTier((data as Record<string, unknown>).plan_tier);
  } catch {
    return 'free';
  }
}

export async function getCreditSummaryForUser(userId: string, context?: unknown): Promise<UserCreditsPayload> {
  if (!isSupabaseServiceRoleConfigured(context)) {
    return {
      configured: false,
      planTier: 'free',
      account: null,
      transactions: [],
      usageLogs: [],
    };
  }

  const supabase = createServiceRoleSupabaseClient(context);

  const { data: initialAccountRow, error: accountError } = await supabase
    .from('credit_accounts')
    .select('id, user_id, balance, reserved_balance, lifetime_granted, lifetime_spent, last_refill_at, updated_at')
    .eq('user_id', userId)
    .maybeSingle();

  if (accountError) {
    logger.warn('Failed to fetch credit_accounts row', accountError.message);
    return { configured: true, planTier: 'free', account: null, transactions: [], usageLogs: [] };
  }

  const accountRow: Record<string, unknown> | null =
    (initialAccountRow as Record<string, unknown> | null) ?? (await ensureCreditAccountRow(supabase, userId));

  const planTier = await getUserPlanTier(userId, context);

  const account: CreditAccountSummary | null = accountRow
    ? {
        id: String(accountRow.id),
        userId: String(accountRow.user_id),
        balance: Number(accountRow.balance ?? 0),
        reservedBalance: Number(accountRow.reserved_balance ?? 0),
        lifetimeGranted: Number(accountRow.lifetime_granted ?? 0),
        lifetimeSpent: Number(accountRow.lifetime_spent ?? 0),
        lastRefillAt: accountRow.last_refill_at ? String(accountRow.last_refill_at) : null,
        updatedAt: String(accountRow.updated_at),
      }
    : null;

  let transactions: CreditTransactionEntry[] = [];

  if (account) {
    const { data: txRows } = await supabase
      .from('credit_transactions')
      .select('id, amount, balance_after, transaction_type, description, created_at')
      .eq('account_id', account.id)
      .order('created_at', { ascending: false })
      .limit(20);

    transactions = (txRows ?? []).map((row: Record<string, unknown>) => ({
      id: String(row.id),
      amount: Number(row.amount ?? 0),
      balanceAfter: Number(row.balance_after ?? 0),
      transactionType: String(row.transaction_type ?? ''),
      description: row.description ? String(row.description) : null,
      createdAt: String(row.created_at),
    }));
  }

  const { data: logRows } = await supabase
    .from('api_audit_logs')
    .select(
      'id, endpoint, provider, model, prompt_tokens, completion_tokens, total_tokens, credits_charged, duration_ms, status_code, created_at',
    )
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(20);

  const usageLogs: CreditUsageLogEntry[] = (logRows ?? []).map((row: Record<string, unknown>) => ({
    id: String(row.id),
    endpoint: String(row.endpoint ?? ''),
    provider: String(row.provider ?? ''),
    model: String(row.model ?? ''),
    promptTokens: Number(row.prompt_tokens ?? 0),
    completionTokens: Number(row.completion_tokens ?? 0),
    totalTokens: Number(row.total_tokens ?? 0),
    creditsCharged: Number(row.credits_charged ?? 0),
    durationMs: row.duration_ms !== null && row.duration_ms !== undefined ? Number(row.duration_ms) : null,
    statusCode: Number(row.status_code ?? 200),
    createdAt: String(row.created_at),
  }));

  return {
    configured: true,
    planTier,
    account,
    transactions,
    usageLogs,
  };
}

export async function ensureMinimumCreditBalance(params: {
  userId: string;
  minCredits: number;
  context?: unknown;
}): Promise<number | null> {
  if (!shouldEnforceCredits(params.context)) {
    return null;
  }

  const supabase = getServiceClientOrThrow(params.context);

  const { data: initialAccountRow, error: accountError } = await supabase
    .from('credit_accounts')
    .select('id, balance, reserved_balance')
    .eq('user_id', params.userId)
    .maybeSingle();

  if (accountError) {
    throw mapReserveRpcError(accountError.message);
  }

  const accountRow: Record<string, unknown> | null =
    (initialAccountRow as Record<string, unknown> | null) ?? (await ensureCreditAccountRow(supabase, params.userId));

  if (!accountRow?.id) {
    throw new ApiError('No credit account was found for your profile. Please contact support.', {
      status: 402,
      code: 'insufficient_credits',
      isRetryable: false,
      provider: PUBLIC_GATEWAY_PROVIDER_LABEL,
    });
  }

  let availableBalance = Number(accountRow.balance ?? 0);

  if (
    (!Number.isFinite(availableBalance) || availableBalance < params.minCredits) &&
    typeof supabase.rpc === 'function'
  ) {
    try {
      const { data: sweptData, error: sweepErr } = await supabase.rpc('sweep_expired_credit_reservations', {
        p_account_id: String(accountRow.id),
        p_user_id: params.userId,
        p_grace_interval: `${CREDIT_RESERVATION_SWEEP_GRACE_SECONDS} seconds`,
      });

      if (!sweepErr && sweptData && typeof sweptData === 'object') {
        const sweptBalance = Number((sweptData as Record<string, unknown>).available_balance);

        if (Number.isFinite(sweptBalance)) {
          availableBalance = sweptBalance;
        }
      }
    } catch (sweepException) {
      logger.warn(
        'sweep_expired_credit_reservations check failed; falling back to stored balance',
        sweepException instanceof Error ? sweepException.message : String(sweepException),
      );
    }
  }

  if (!Number.isFinite(availableBalance) || availableBalance < params.minCredits) {
    throw new ApiError('Insufficient ORIX credits remaining. Review your credit balance or plan to continue.', {
      status: 402,
      code: 'insufficient_credits',
      isRetryable: false,
      provider: PUBLIC_GATEWAY_PROVIDER_LABEL,
    });
  }

  return availableBalance;
}

/**
 * Pure read-only check that an account holds a strictly positive credit balance
 * (`balance > 0`), performing no inserts, sweeps, or reservations. Used by
 * free capped helpers such as `/api/enhancer`.
 */
export async function ensurePositiveCreditBalanceReadOnly(params: {
  userId: string;
  context?: unknown;
}): Promise<number | null> {
  if (!shouldEnforceCredits(params.context)) {
    return null;
  }

  const supabase = getServiceClientOrThrow(params.context);

  const { data: accountRow, error: accountError } = await supabase
    .from('credit_accounts')
    .select('balance')
    .eq('user_id', params.userId)
    .maybeSingle();

  if (accountError) {
    throw mapReserveRpcError(accountError.message);
  }

  const availableBalance = Number((accountRow as { balance?: unknown } | null)?.balance ?? 0);

  if (!accountRow || !Number.isFinite(availableBalance) || availableBalance <= 0) {
    throw new ApiError('Insufficient ORIX credits remaining. Review your credit balance or plan to continue.', {
      status: 402,
      code: 'insufficient_credits',
      isRetryable: false,
      provider: PUBLIC_GATEWAY_PROVIDER_LABEL,
    });
  }

  return availableBalance;
}

export async function reserveCreditsForRequest(params: {
  userId: string;
  endpoint: GatewayEndpoint;
  provider: string;
  model: string;
  amount: number;
  idempotencyKey: string;
  context?: unknown;
}): Promise<CreditReservation> {
  const supabase = getServiceClientOrThrow(params.context);

  const { data: initialAccountRow, error: accountError } = await supabase
    .from('credit_accounts')
    .select('id, balance, reserved_balance')
    .eq('user_id', params.userId)
    .maybeSingle();

  if (accountError) {
    throw mapReserveRpcError(accountError.message);
  }

  const accountRow: Record<string, unknown> | null =
    (initialAccountRow as Record<string, unknown> | null) ?? (await ensureCreditAccountRow(supabase, params.userId));

  if (!accountRow?.id) {
    throw new ApiError('No credit account was found for your profile. Please contact support.', {
      status: 402,
      code: 'insufficient_credits',
      isRetryable: false,
      provider: PUBLIC_GATEWAY_PROVIDER_LABEL,
    });
  }

  const { data, error } = await supabase.rpc('reserve_credits', {
    p_account_id: String(accountRow.id),
    p_user_id: params.userId,
    p_amount: roundCredits(params.amount),
    p_idempotency_key: params.idempotencyKey,
    p_provider: params.provider,
    p_model: params.model,
    p_duration_interval: `${CREDIT_RESERVATION_TTL_MINUTES} minutes`,
  });

  if (error || !data) {
    throw mapReserveRpcError(error?.message || 'Credit reservation failed');
  }

  const payload = data as Record<string, unknown>;

  return {
    reservationId: String(payload.reservation_id),
    accountId: String(payload.account_id),
    userId: String(payload.user_id),
    amountReserved: Number(payload.amount_reserved ?? params.amount),
    availableBalance: Number(payload.available_balance ?? 0),
    reservedBalance: Number(payload.reserved_balance ?? 0),
    expiresAt: String(payload.expires_at ?? ''),
    idempotencyKey: params.idempotencyKey,
  };
}

export async function settleCreditReservation(params: {
  reservationId: string;
  userId: string;
  amountReserved: number;
  actualCredits: number;
  context?: unknown;
}): Promise<CreditSettlementResult> {
  const supabase = getServiceClientOrThrow(params.context);
  const clampedUsage = Math.min(params.amountReserved, roundCredits(Math.max(0, params.actualCredits)));

  const { data, error } = await supabase.rpc('settle_credit_reservation', {
    p_reservation_id: params.reservationId,
    p_actual_usage: clampedUsage,
    p_user_id: params.userId,
  });

  if (error || !data) {
    throw new ApiError(`Failed to settle credit reservation: ${error?.message ?? 'unknown error'}`, {
      status: 500,
      code: 'settlement_failed',
      isRetryable: false,
      provider: PUBLIC_GATEWAY_PROVIDER_LABEL,
    });
  }

  const payload = data as Record<string, unknown>;
  const status = String(payload.status ?? 'success');

  if (status === 'already_expired' || status === 'expired') {
    logger.warn(
      `Attempted to settle expired/already-swept reservation ${params.reservationId} for user ${params.userId}; treating as safe no-op.`,
    );
  }

  return {
    status,
    reservationId: String(payload.reservation_id ?? params.reservationId),
    amountReserved: Number(payload.amount_reserved ?? params.amountReserved),
    amountSettled: Number(payload.amount_settled ?? clampedUsage),
    amountRefunded: Number(payload.amount_refunded ?? 0),
    availableBalance: Number(payload.available_balance ?? 0),
    reservedBalance: Number(payload.reserved_balance ?? 0),
  };
}

export async function cancelCreditReservation(params: {
  reservationId: string;
  userId: string;
  reason: string;
  context?: unknown;
}): Promise<CreditCancellationResult> {
  const supabase = getServiceClientOrThrow(params.context);

  const { data, error } = await supabase.rpc('cancel_credit_reservation', {
    p_reservation_id: params.reservationId,
    p_user_id: params.userId,
    p_reason: params.reason,
  });

  if (error || !data) {
    throw new ApiError(`Failed to cancel credit reservation: ${error?.message ?? 'unknown error'}`, {
      status: 500,
      code: 'cancellation_failed',
      isRetryable: false,
      provider: PUBLIC_GATEWAY_PROVIDER_LABEL,
    });
  }

  const payload = data as Record<string, unknown>;
  const status = String(payload.status ?? 'success');

  if (status === 'already_expired' || status === 'expired') {
    logger.warn(
      `Attempted to settle expired/already-swept reservation ${params.reservationId} for user ${params.userId}; treating as safe no-op.`,
    );
  }

  return {
    status,
    reservationId: String(payload.reservation_id ?? params.reservationId),
    amountReserved: Number(payload.amount_reserved ?? 0),
    amountRefunded: Number(payload.amount_refunded ?? 0),
    availableBalance: Number(payload.available_balance ?? 0),
    reservedBalance: Number(payload.reserved_balance ?? 0),
  };
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function recordAiAuditLog(params: {
  userId: string;
  conversationId?: string | null;
  turnId?: string | null;
  endpoint: GatewayEndpoint;
  provider: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cacheHitTokens?: number | null;
  cacheMissTokens?: number | null;
  creditsCharged: number;
  durationMs: number;
  statusCode: number;
  errorCode?: string | null;
  refundReason?: string | null;
  internalErrorDetails?: string | null;
  request?: Request;
  context?: unknown;
}): Promise<void> {
  if (!isSupabaseServiceRoleConfigured(params.context)) {
    return;
  }

  try {
    const supabase = createServiceRoleSupabaseClient(params.context);
    const ipAddress = params.request ? (getTrustedClientIP(params.request, params.context) ?? null) : null;
    const userAgent = params.request?.headers.get('user-agent')?.slice(0, 255) ?? null;
    const promptTokens = Math.max(0, Math.round(params.promptTokens));

    const cacheHitTokens =
      typeof params.cacheHitTokens === 'number' && Number.isFinite(params.cacheHitTokens)
        ? Math.min(promptTokens, Math.max(0, Math.round(params.cacheHitTokens)))
        : 0;
    const cacheMissTokens =
      typeof params.cacheMissTokens === 'number' && Number.isFinite(params.cacheMissTokens)
        ? Math.max(0, Math.round(params.cacheMissTokens))
        : Math.max(0, promptTokens - cacheHitTokens);

    const rawConversationId = params.conversationId?.trim() || null;
    const uuidConversationId = rawConversationId && UUID_REGEX.test(rawConversationId) ? rawConversationId : null;

    const buildAuditRow = (resolvedConversationUuid: string | null) => ({
      user_id: params.userId,
      conversation_id: resolvedConversationUuid,
      client_conversation_id: rawConversationId,
      turn_id: params.turnId ?? null,
      endpoint: params.endpoint,
      provider: params.provider,
      model: params.model,
      prompt_tokens: promptTokens,
      completion_tokens: Math.max(0, Math.round(params.completionTokens)),
      total_tokens: Math.max(0, Math.round(params.totalTokens)),
      cache_hit_tokens: cacheHitTokens,
      cache_miss_tokens: cacheMissTokens,
      credits_charged: roundCredits(Math.max(0, params.creditsCharged)),
      duration_ms: Math.max(0, Math.round(params.durationMs)),
      status_code: params.statusCode,
      error_code: params.errorCode ?? null,
      refund_reason: params.refundReason ?? null,
      internal_error_details: params.internalErrorDetails ? params.internalErrorDetails.slice(0, 1000) : null,
      ip_address: ipAddress,
      user_agent: userAgent,
    });

    const insertRes = await supabase.from('api_audit_logs').insert(buildAuditRow(uuidConversationId));
    const insertError = (insertRes as { error?: { code?: string; message?: string } | null } | undefined)?.error;

    if (insertError && uuidConversationId && (insertError.code === '22P02' || insertError.code === '23503')) {
      // Unsynced cloud UUID must not drop the audit log entry; preserve client_conversation_id while clearing FK.
      await supabase.from('api_audit_logs').insert(buildAuditRow(null));
    }
  } catch (error) {
    logger.warn('Failed to write api_audit_logs entry', error instanceof Error ? error.message : String(error));
  }
}

export function buildAutoPilotMarginDetails(params: {
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number | null;
  cacheMissTokens?: number | null;
  totalTokens: number;
  billedCredits: number;
  turnId?: string | null;
  tier?: AutoPilotTier;
  routingSource?: string;
  planTier?: PlanTier;
  classifierUsage?: AutoPilotClassifierUsage;
  isContinuation?: boolean;
  turnCreditsCharged?: number;
  extraErrorDetails?: string;
  context?: unknown;
}): string | null {
  const clf = params.classifierUsage;
  const combinedIn = params.inputTokens + (clf?.inputTokens ?? 0);
  const combinedOut = params.outputTokens + (clf?.outputTokens ?? 0);
  const combinedCache = (params.cacheReadTokens ?? 0) + (clf?.cacheReadTokens ?? 0);
  const combinedTotal = params.totalTokens + (clf?.totalTokens ?? 0);

  if (params.tier === undefined && !clf && !params.isContinuation && !params.turnId) {
    return params.extraErrorDetails ?? null;
  }

  const actualTokenCostCredits = calculateCreditsFromTokenUsage(
    {
      inputTokens: combinedIn,
      outputTokens: combinedOut,
      cacheReadTokens: combinedCache,
      totalTokens: combinedTotal,
    },
    params.context,
  );
  const estimatedUsdCost = Number(
    (
      estimateProviderTokenCostUsd({
        provider: params.provider,
        model: params.model,
        inputTokens: params.inputTokens,
        outputTokens: params.outputTokens,
        cacheReadTokens: params.cacheReadTokens,
        cacheMissTokens: params.cacheMissTokens,
        context: params.context,
      }) +
      (clf
        ? estimateProviderTokenCostUsd({
            provider: clf.provider,
            model: clf.model,
            inputTokens: clf.inputTokens,
            outputTokens: clf.outputTokens,
            cacheReadTokens: clf.cacheReadTokens,
            cacheMissTokens: clf.cacheMissTokens,
            context: params.context,
          })
        : 0)
    ).toFixed(6),
  );

  const resolvedCacheHit =
    typeof params.cacheReadTokens === 'number' && Number.isFinite(params.cacheReadTokens)
      ? Math.min(params.inputTokens, Math.max(0, params.cacheReadTokens))
      : 0;
  const resolvedCacheMiss =
    typeof params.cacheMissTokens === 'number' && Number.isFinite(params.cacheMissTokens)
      ? Math.max(0, params.cacheMissTokens)
      : Math.max(0, params.inputTokens - resolvedCacheHit);

  return JSON.stringify({
    telemetryKind: 'autopilot_margin',
    ...(params.turnId ? { turnId: params.turnId } : {}),
    ...(params.isContinuation ? { isContinuation: true } : {}),
    ...(params.tier !== undefined ? { tier: params.tier } : {}),
    ...(params.routingSource ? { routingSource: params.routingSource } : {}),
    ...(params.planTier ? { planTier: params.planTier } : {}),
    billedCredits: roundCredits(params.billedCredits),
    ...(params.turnCreditsCharged !== undefined ? { turnCreditsCharged: roundCredits(params.turnCreditsCharged) } : {}),
    actualTokenCostCredits,
    estimatedUsdCost,
    generationTokens: {
      inputTokens: params.inputTokens,
      outputTokens: params.outputTokens,
      cacheReadTokens: params.cacheReadTokens,
      cacheHitTokens: resolvedCacheHit,
      cacheMissTokens: resolvedCacheMiss,
      totalTokens: params.totalTokens,
    },
    ...(clf ? { classifierTokens: clf } : {}),
    ...(params.extraErrorDetails ? { errorDetails: params.extraErrorDetails.slice(0, 400) } : {}),
  });
}

export async function recordContinuationAuditLog(params: {
  userId: string;
  conversationId?: string | null;
  turnId: string;
  tier: AutoPilotTier;
  planTier?: PlanTier;
  turnCreditsCharged?: number;
  endpoint: GatewayEndpoint;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number | null;
  cacheMissTokens?: number | null;
  totalTokens: number;
  durationMs: number;
  statusCode: number;
  errorCode?: string | null;
  extraErrorDetails?: string;
  request?: Request;
  context?: unknown;
}): Promise<void> {
  const cacheHitTokens =
    typeof params.cacheReadTokens === 'number' && Number.isFinite(params.cacheReadTokens)
      ? Math.min(params.inputTokens, Math.max(0, Math.round(params.cacheReadTokens)))
      : 0;
  const cacheMissTokens =
    typeof params.cacheMissTokens === 'number' && Number.isFinite(params.cacheMissTokens)
      ? Math.max(0, Math.round(params.cacheMissTokens))
      : Math.max(0, Math.round(params.inputTokens - cacheHitTokens));

  const details = buildAutoPilotMarginDetails({
    provider: params.provider,
    model: params.model,
    inputTokens: params.inputTokens,
    outputTokens: params.outputTokens,
    cacheReadTokens: params.cacheReadTokens,
    cacheMissTokens: params.cacheMissTokens,
    totalTokens: params.totalTokens,
    billedCredits: 0,
    turnId: params.turnId,
    tier: params.tier,
    routingSource: 'turn-continuation',
    planTier: params.planTier,
    isContinuation: true,
    turnCreditsCharged: params.turnCreditsCharged,
    extraErrorDetails: params.extraErrorDetails,
    context: params.context,
  });

  await recordAiAuditLog({
    userId: params.userId,
    conversationId: params.conversationId,
    turnId: params.turnId,
    endpoint: params.endpoint,
    provider: params.provider,
    model: params.model,
    promptTokens: params.inputTokens,
    completionTokens: params.outputTokens,
    totalTokens: params.totalTokens,
    cacheHitTokens,
    cacheMissTokens,
    creditsCharged: 0,
    durationMs: params.durationMs,
    statusCode: params.statusCode,
    errorCode: params.errorCode,
    internalErrorDetails: details,
    request: params.request,
    context: params.context,
  });
}

export async function createCreditReservationSession(params: {
  userId: string;
  endpoint: GatewayEndpoint;
  provider?: string;
  model?: string;
  estimatedPromptChars?: number;
  tier?: AutoPilotTier;
  fixedCreditCost?: number;
  routingSource?: string;
  planTier?: PlanTier;
  classifierUsage?: AutoPilotClassifierUsage;
  idempotencyKey: string;
  conversationId?: string | null;
  turnId?: string | null;
  request?: Request;
  context?: unknown;
}): Promise<CreditReservationSession> {
  const startedAt = Date.now();
  const enforced = shouldEnforceCredits(params.context);

  let activeProvider = params.provider || PUBLIC_GATEWAY_PROVIDER_LABEL;
  let activeModel = params.model || 'managed-auto';

  const fixedTierCost =
    typeof params.fixedCreditCost === 'number' && Number.isFinite(params.fixedCreditCost) && params.fixedCreditCost > 0
      ? roundCredits(params.fixedCreditCost)
      : params.tier !== undefined
        ? getTierCreditCost(params.tier, params.context)
        : undefined;

  let reservation: CreditReservation | null = null;

  if (enforced) {
    const amount =
      fixedTierCost ?? estimateReservationCredits(params.endpoint, params.estimatedPromptChars ?? 0, params.context);
    reservation = await reserveCreditsForRequest({
      userId: params.userId,
      endpoint: params.endpoint,
      provider: activeProvider,
      model: activeModel,
      amount,
      idempotencyKey: params.idempotencyKey,
      context: params.context,
    });
  }

  let activeTurnId: string | null = params.turnId ?? null;
  let inputTokens = 0;
  let outputTokens = 0;
  let mainOutputTokens = 0;
  let streamedOutputObserved = false;
  let streamedDeltaChars = 0;
  let cacheReadTokens = 0;
  let cacheMissTokens = 0;
  let hasCacheReadMetrics = false;
  let hasCacheMissMetrics = false;
  let totalTokens = 0;
  let settled = false;
  let cancelled = false;
  let finalizationPromise: Promise<CreditSettlementResult | null> | null = null;

  const getStreamedOutputTokens = () => (streamedOutputObserved ? Math.max(1, Math.ceil(streamedDeltaChars / 4)) : 0);

  const getAuditCacheBreakdown = (clf?: AutoPilotClassifierUsage) => {
    const genHit = hasCacheReadMetrics ? Math.min(inputTokens, Math.max(0, Math.round(cacheReadTokens))) : 0;

    const genMiss = hasCacheMissMetrics
      ? Math.max(0, Math.round(cacheMissTokens))
      : Math.max(0, Math.round(inputTokens - genHit));
    const clfHit =
      clf && typeof clf.cacheReadTokens === 'number' && Number.isFinite(clf.cacheReadTokens)
        ? Math.min(clf.inputTokens, Math.max(0, Math.round(clf.cacheReadTokens)))
        : 0;
    const clfMiss =
      clf && typeof clf.cacheMissTokens === 'number' && Number.isFinite(clf.cacheMissTokens)
        ? Math.max(0, Math.round(clf.cacheMissTokens))
        : clf
          ? Math.max(0, Math.round(clf.inputTokens - clfHit))
          : 0;

    return {
      cacheHitTokens: genHit + clfHit,
      cacheMissTokens: genMiss + clfMiss,
    };
  };

  const buildMarginDetails = (billedCredits: number, extraErrorDetails?: string): string | null => {
    if (params.tier === undefined && fixedTierCost === undefined && !params.classifierUsage && !activeTurnId) {
      return extraErrorDetails ?? null;
    }

    return buildAutoPilotMarginDetails({
      provider: activeProvider,
      model: activeModel,
      inputTokens,
      outputTokens,
      cacheReadTokens: hasCacheReadMetrics ? cacheReadTokens : null,
      cacheMissTokens: hasCacheMissMetrics ? cacheMissTokens : null,
      totalTokens,
      billedCredits,
      turnId: activeTurnId,
      tier: params.tier,
      routingSource: params.routingSource,
      planTier: params.planTier,
      classifierUsage: params.classifierUsage,
      extraErrorDetails,
      context: params.context,
    });
  };

  const session: CreditReservationSession = {
    get active() {
      return reservation !== null;
    },
    get reservation() {
      return reservation;
    },
    get settled() {
      return settled;
    },
    get cancelled() {
      return cancelled;
    },
    get mainOutputTokens() {
      return mainOutputTokens;
    },
    get streamedOutputObserved() {
      return streamedOutputObserved;
    },
    get streamedOutputTokens() {
      return getStreamedOutputTokens();
    },
    setTurnId(turnId) {
      activeTurnId = turnId ?? null;
    },
    recordStreamedOutputChunk(chunk) {
      if (!chunk || typeof chunk !== 'object') {
        return;
      }

      const part = chunk as {
        type?: unknown;
        text?: unknown;
        delta?: unknown;
        inputTextDelta?: unknown;
        textDelta?: unknown;
        input?: unknown;
        args?: unknown;
      };

      if (part.type === 'text-delta' || part.type === 'reasoning-delta' || part.type === 'tool-input-delta') {
        streamedOutputObserved = true;

        const textPiece =
          typeof part.text === 'string'
            ? part.text
            : typeof part.delta === 'string'
              ? part.delta
              : typeof part.inputTextDelta === 'string'
                ? part.inputTextDelta
                : typeof part.textDelta === 'string'
                  ? part.textDelta
                  : '';

        streamedDeltaChars += textPiece.length;

        return;
      }

      if (part.type === 'tool-call') {
        streamedOutputObserved = true;

        if (streamedDeltaChars === 0) {
          const serialized =
            typeof part.input === 'string'
              ? part.input
              : part.input && typeof part.input === 'object'
                ? JSON.stringify(part.input)
                : part.args && typeof part.args === 'object'
                  ? JSON.stringify(part.args)
                  : '';
          streamedDeltaChars += serialized.length;
        }
      }
    },
    addUsage(usage) {
      inputTokens += Math.max(0, Number(usage.inputTokens ?? 0) || 0);

      const outTok = Math.max(0, Number(usage.outputTokens ?? 0) || 0);
      outputTokens += outTok;

      if (!usage.telemetryOnly) {
        mainOutputTokens += outTok;
      }

      if (typeof usage.cacheReadTokens === 'number' && Number.isFinite(usage.cacheReadTokens)) {
        hasCacheReadMetrics = true;
        cacheReadTokens += Math.max(0, usage.cacheReadTokens);
      }

      if (typeof usage.cacheMissTokens === 'number' && Number.isFinite(usage.cacheMissTokens)) {
        hasCacheMissMetrics = true;
        cacheMissTokens += Math.max(0, usage.cacheMissTokens);
      } else if (
        typeof usage.cacheReadTokens === 'number' &&
        Number.isFinite(usage.cacheReadTokens) &&
        typeof usage.inputTokens === 'number' &&
        Number.isFinite(usage.inputTokens)
      ) {
        hasCacheMissMetrics = true;
        cacheMissTokens += Math.max(0, usage.inputTokens - Math.max(0, usage.cacheReadTokens));
      }

      const addedTotal = Number(usage.totalTokens ?? 0) || 0;
      totalTokens +=
        addedTotal > 0 ? addedTotal : (Number(usage.inputTokens ?? 0) || 0) + (Number(usage.outputTokens ?? 0) || 0);

      if (usage.provider) {
        activeProvider = usage.provider;
      }

      if (usage.model) {
        activeModel = usage.model;
      }
    },
    async settle(statusCode = 200) {
      if (settled || cancelled) {
        return null;
      }

      if (finalizationPromise) {
        return finalizationPromise;
      }

      finalizationPromise = (async () => {
        settled = true;

        const effectiveGenOutputTokens = outputTokens > 0 ? outputTokens : getStreamedOutputTokens();

        const actualChargeCredits =
          fixedTierCost ??
          calculateCreditsFromTokenUsage(
            { inputTokens, outputTokens: effectiveGenOutputTokens, cacheReadTokens, totalTokens },
            params.context,
          );

        let settlement: CreditSettlementResult | null = null;

        if (reservation) {
          settlement = await settleCreditReservation({
            reservationId: reservation.reservationId,
            userId: params.userId,
            amountReserved: reservation.amountReserved,
            actualCredits: actualChargeCredits,
            context: params.context,
          });
        }

        const clf = params.classifierUsage;
        const billedCredits = settlement?.amountSettled ?? 0;
        const auditCache = getAuditCacheBreakdown(clf);

        await recordAiAuditLog({
          userId: params.userId,
          conversationId: params.conversationId,
          turnId: activeTurnId,
          endpoint: params.endpoint,
          provider: activeProvider,
          model: activeModel,
          promptTokens: inputTokens + (clf?.inputTokens ?? 0),
          completionTokens: effectiveGenOutputTokens + (clf?.outputTokens ?? 0),
          totalTokens:
            (totalTokens > 0 ? totalTokens : inputTokens + effectiveGenOutputTokens) + (clf?.totalTokens ?? 0),
          cacheHitTokens: auditCache.cacheHitTokens,
          cacheMissTokens: auditCache.cacheMissTokens,
          creditsCharged: billedCredits,
          durationMs: Date.now() - startedAt,
          statusCode,
          internalErrorDetails: buildMarginDetails(billedCredits),
          request: params.request,
          context: params.context,
        });

        return settlement;
      })();

      return finalizationPromise;
    },
    async cancel(
      reason: string,
      statusCode = 500,
      errorCode = 'provider_error',
      internalErrorDetails,
      refundReason?: string,
    ) {
      if (settled || cancelled) {
        return;
      }

      if (finalizationPromise) {
        await finalizationPromise;
        return;
      }

      finalizationPromise = (async () => {
        cancelled = true;

        if (reservation) {
          try {
            await cancelCreditReservation({
              reservationId: reservation.reservationId,
              userId: params.userId,
              reason,
              context: params.context,
            });
          } catch (err) {
            logger.error(
              'Failed to cancel credit reservation cleanly',
              err instanceof Error ? err.message : String(err),
            );
          }
        }

        const clf = params.classifierUsage;
        const auditCache = getAuditCacheBreakdown(clf);

        await recordAiAuditLog({
          userId: params.userId,
          conversationId: params.conversationId,
          turnId: activeTurnId,
          endpoint: params.endpoint,
          provider: activeProvider,
          model: activeModel,
          promptTokens: inputTokens + (clf?.inputTokens ?? 0),
          completionTokens: outputTokens + (clf?.outputTokens ?? 0),
          totalTokens: totalTokens + (clf?.totalTokens ?? 0),
          cacheHitTokens: auditCache.cacheHitTokens,
          cacheMissTokens: auditCache.cacheMissTokens,
          creditsCharged: 0,
          durationMs: Date.now() - startedAt,
          statusCode,
          errorCode,
          refundReason: refundReason ?? errorCode,
          internalErrorDetails: buildMarginDetails(0, internalErrorDetails),
          request: params.request,
          context: params.context,
        });

        return null;
      })();

      await finalizationPromise;
    },
    async finalizeOnStreamEnd(wasAborted = false, endReason) {
      if (settled || cancelled) {
        return null;
      }

      const streamedOutputTokens = getStreamedOutputTokens();

      const decision = decideTurnSettlement({
        mainOutputTokens,
        streamedOutputTokens,
        streamedOutputObserved,
        endReason: endReason ?? (wasAborted ? 'aborted' : 'stop'),
        userAborted: wasAborted,
      });

      if (decision.action === 'settle') {
        return session.settle(wasAborted ? 499 : 200);
      }

      const resolvedReason = decision.refundReason ?? (wasAborted ? 'aborted_before_output' : 'zero_main_output');
      const statusCode = wasAborted ? 499 : 500;
      const errorCode = wasAborted ? 'aborted' : resolvedReason;

      const message = wasAborted
        ? 'Client aborted before main output generation'
        : `Refunded turn reservation (${resolvedReason})`;

      await session.cancel(message, statusCode, errorCode, undefined, resolvedReason);

      return null;
    },
  };

  return session;
}
