import { wrapLanguageModel, type LanguageModel } from 'ai';
import { normalizeGatewayError, shouldAttemptFallback, toSafeGatewayApiError } from './errors';
import {
  GATEWAY_PROVIDER_DEFINITIONS,
  getManagedAdapter,
  readServerEnvVar,
  resolveDeepSeekThinkingType,
  resolveGatewayTargets,
} from './providers';
import { extractTokenUsageFromResult, recordGatewayUsage } from './telemetry';
import type {
  AutoPilotTier,
  GatewayEndpoint,
  GatewayErrorCategory,
  GatewayRateLimiter,
  GatewayRoutePolicyId,
  GatewayUsageMetadata,
  ManagedProviderId,
  PlanTier,
  ProviderHealthSnapshot,
  RateLimitDecision,
  ResolvedGatewayTarget,
} from './types';
import { ApiError, RequestAbortedError } from '~/lib/.server/api/errors';
import { isReasoningModel } from '~/lib/.server/llm/constants';
import { consumeDistributedRateLimit } from '~/lib/.server/rate-limit';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('ai-gateway.router');

const DEFAULT_CONNECT_TIMEOUT_MS = 30_000;
const DEFAULT_REASONING_CONNECT_TIMEOUT_MS = 60_000;
const DEFAULT_SAME_PROVIDER_RETRY_DELAY_MS = 200;
const DEFAULT_COOLDOWN_MS = 30_000;
const DEFAULT_FAILURE_THRESHOLD = 3;
const DEFAULT_MAX_CONCURRENT_PER_USER = 4;
const DEFAULT_FREE_USER_RPM = 3;
const DEFAULT_FREE_USER_RPH = 15;
const DEFAULT_PRO_USER_RPM = 10;
const DEFAULT_PRO_USER_RPH = 120;
const DEFAULT_ENHANCER_DAILY_FREE = 10;
const DEFAULT_ENHANCER_DAILY_PRO = 50;
const RATE_LIMIT_WINDOW_MS = 60_000;
const HOUR_LIMIT_WINDOW_MS = 3_600_000;
const ENHANCER_DAILY_WINDOW_MS = 86_400_000;

interface MutableHealthState {
  consecutiveFailures: number;
  lastFailureAt: number | null;
  lastSuccessAt: number | null;
  cooldownUntil: number | null;
}

/**
 * Process-local circuit breaker & health tracker per managed provider.
 * MVP-scale invariant: keeping this state in memory per Worker isolate is safe because
 * it is purely a short-lived (30s cooldown) failover optimization; persistent billing and
 * abuse rate limits live in Postgres. Worst case across isolates is a cold isolate tries
 * the primary provider once before learning it is degraded.
 */
class ProviderHealthTracker {
  private readonly _states = new Map<ManagedProviderId, MutableHealthState>();

  private _getOrCreate(providerId: ManagedProviderId): MutableHealthState {
    let state = this._states.get(providerId);

    if (!state) {
      state = {
        consecutiveFailures: 0,
        lastFailureAt: null,
        lastSuccessAt: null,
        cooldownUntil: null,
      };
      this._states.set(providerId, state);
    }

    return state;
  }

  isOpen(providerId: ManagedProviderId, now = Date.now()): boolean {
    const state = this._states.get(providerId);

    return Boolean(state?.cooldownUntil && now < state.cooldownUntil);
  }

  recordSuccess(providerId: ManagedProviderId, now = Date.now()): void {
    const state = this._getOrCreate(providerId);
    state.consecutiveFailures = 0;
    state.cooldownUntil = null;
    state.lastSuccessAt = now;
  }

  recordRetryableFailure(
    providerId: ManagedProviderId,
    options: { failureThreshold?: number; cooldownMs?: number; now?: number } = {},
  ): void {
    const now = options.now ?? Date.now();
    const failureThreshold = options.failureThreshold ?? DEFAULT_FAILURE_THRESHOLD;
    const cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
    const state = this._getOrCreate(providerId);

    state.consecutiveFailures += 1;
    state.lastFailureAt = now;

    if (state.consecutiveFailures >= failureThreshold) {
      state.cooldownUntil = now + cooldownMs;
    }
  }

  getSnapshot(providerId: ManagedProviderId, now = Date.now()): ProviderHealthSnapshot {
    const state = this._getOrCreate(providerId);

    const circuitState: ProviderHealthSnapshot['circuitState'] = state.cooldownUntil
      ? now < state.cooldownUntil
        ? 'open'
        : 'half-open'
      : 'closed';

    return {
      providerId,
      circuitState,
      consecutiveFailures: state.consecutiveFailures,
      lastFailureAt: state.lastFailureAt,
      lastSuccessAt: state.lastSuccessAt,
      cooldownUntil: state.cooldownUntil,
    };
  }

  reset(): void {
    this._states.clear();
  }
}

export class InMemoryGatewayRateLimiter implements GatewayRateLimiter {
  private readonly _buckets = new Map<string, { count: number; resetAt: number }>();

  consume(key: string, limit: number, windowMs: number): RateLimitDecision {
    const now = Date.now();

    if (this._buckets.size > 5_000) {
      for (const [entryKey, bucket] of this._buckets) {
        if (bucket.resetAt <= now) {
          this._buckets.delete(entryKey);
        }
      }
    }

    const existing = this._buckets.get(key);

    if (!existing || existing.resetAt <= now) {
      const resetAt = now + windowMs;
      this._buckets.set(key, { count: 1, resetAt });

      return { allowed: true, remaining: Math.max(0, limit - 1), resetAt };
    }

    if (existing.count >= limit) {
      return { allowed: false, remaining: 0, resetAt: existing.resetAt };
    }

    existing.count += 1;

    return { allowed: true, remaining: Math.max(0, limit - existing.count), resetAt: existing.resetAt };
  }

  reset(): void {
    this._buckets.clear();
  }
}

const healthTracker = new ProviderHealthTracker();
const defaultRateLimiter = new InMemoryGatewayRateLimiter();

let activeRateLimiter: GatewayRateLimiter = defaultRateLimiter;
let hasCustomRateLimiter = false;

/**
 * In-memory per-isolate concurrent stream counter per user.
 * MVP-scale invariant: keeping concurrency in memory is safe because this is only a soft
 * latency/resource guard against one isolate running too many parallel streams for a user;
 * strict per-minute/per-hour quotas and credit reservations are enforced atomically in Postgres.
 */
const activeConcurrentByUser = new Map<string, number>();

export function setGatewayRateLimiter(limiter: GatewayRateLimiter): void {
  activeRateLimiter = limiter;
  hasCustomRateLimiter = true;
}

export function resetGatewayStateForTesting(): void {
  healthTracker.reset();
  defaultRateLimiter.reset();
  activeRateLimiter = defaultRateLimiter;
  hasCustomRateLimiter = false;
  activeConcurrentByUser.clear();
}

export function getManagedProviderHealthSnapshots(): ProviderHealthSnapshot[] {
  return (Object.keys(GATEWAY_PROVIDER_DEFINITIONS) as ManagedProviderId[]).map((id) => healthTracker.getSnapshot(id));
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) {
    return fallback;
  }

  const parsed = Number.parseInt(value, 10);

  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function acquireConcurrencySlot(userId: string, maxConcurrent: number): () => void {
  const current = activeConcurrentByUser.get(userId) ?? 0;

  if (current >= maxConcurrent) {
    throw new ApiError('Too many active AI generation requests. Please wait for an active request to finish.', {
      status: 429,
      code: 'concurrency_limit_exceeded',
      isRetryable: true,
      provider: 'ORIX AI',
    });
  }

  activeConcurrentByUser.set(userId, current + 1);

  let released = false;

  return () => {
    if (released) {
      return;
    }

    released = true;

    const latest = activeConcurrentByUser.get(userId) ?? 0;

    if (latest <= 1) {
      activeConcurrentByUser.delete(userId);
    } else {
      activeConcurrentByUser.set(userId, latest - 1);
    }
  };
}

export interface PlanRateLimitConfig {
  rpm: number;
  rph: number;
}

export function getPlanRateLimits(planTier: PlanTier = 'free', serverEnv?: unknown): PlanRateLimitConfig {
  const isPro = planTier === 'pro' || planTier === 'enterprise';
  const legacyUserRpm = readServerEnvVar('ORIX_AI_USER_RPM', serverEnv);

  if (isPro) {
    const rpm = parsePositiveInt(readServerEnvVar('ORIX_PRO_RPM', serverEnv) ?? legacyUserRpm, DEFAULT_PRO_USER_RPM);

    const rph = parsePositiveInt(readServerEnvVar('ORIX_PRO_RPH', serverEnv), DEFAULT_PRO_USER_RPH);

    return { rpm, rph };
  }

  const rpm = parsePositiveInt(readServerEnvVar('ORIX_FREE_RPM', serverEnv) ?? legacyUserRpm, DEFAULT_FREE_USER_RPM);

  const rph = parsePositiveInt(readServerEnvVar('ORIX_FREE_RPH', serverEnv), DEFAULT_FREE_USER_RPH);

  return { rpm, rph };
}

async function consumePlanWindow(
  key: string,
  limit: number,
  windowMs: number,
  serverEnv?: unknown,
): Promise<RateLimitDecision> {
  if (hasCustomRateLimiter) {
    return await activeRateLimiter.consume(key, limit, windowMs);
  }

  return await consumeDistributedRateLimit({
    key,
    limit,
    windowMs,
    failPolicy: 'closed',
    serverEnv,
    inMemoryFallback: activeRateLimiter,
  });
}

export async function consumePlanRateLimit(
  userId: string,
  endpoint: GatewayEndpoint,
  serverEnv?: unknown,
  planTier: PlanTier = 'free',
): Promise<PlanRateLimitConfig> {
  const limits = getPlanRateLimits(planTier, serverEnv);

  const minuteDecision = await consumePlanWindow(
    `${userId}:${endpoint}:${planTier}:min`,
    limits.rpm,
    RATE_LIMIT_WINDOW_MS,
    serverEnv,
  );

  if (!minuteDecision.allowed) {
    throw new ApiError(
      `AI request per-minute rate limit exceeded (${limits.rpm}/min on ${planTier} plan). Please wait briefly before retrying.`,
      {
        status: 429,
        code: 'gateway_rate_limit_exceeded',
        isRetryable: true,
        provider: 'ORIX AI',
      },
    );
  }

  const hourDecision = await consumePlanWindow(
    `${userId}:${endpoint}:${planTier}:hr`,
    limits.rph,
    HOUR_LIMIT_WINDOW_MS,
    serverEnv,
  );

  if (!hourDecision.allowed) {
    throw new ApiError(
      `AI request hourly rate limit exceeded (${limits.rph}/hr on ${planTier} plan). Please upgrade or wait before retrying.`,
      {
        status: 429,
        code: 'gateway_rate_limit_exceeded',
        isRetryable: true,
        provider: 'ORIX AI',
      },
    );
  }

  return limits;
}

export async function consumeEnhancerDailyLimit(params: {
  userId: string;
  planTier?: PlanTier;
  serverEnv?: unknown;
  context?: unknown;
}): Promise<void> {
  const planTier = params.planTier ?? 'free';
  const isPro = planTier === 'pro' || planTier === 'enterprise';

  const freeDaily = parsePositiveInt(
    readServerEnvVar('ORIX_ENHANCER_DAILY_FREE', params.serverEnv),
    DEFAULT_ENHANCER_DAILY_FREE,
  );
  const proDaily = parsePositiveInt(
    readServerEnvVar('ORIX_ENHANCER_DAILY_PRO', params.serverEnv),
    DEFAULT_ENHANCER_DAILY_PRO,
  );

  const dailyLimit = isPro ? proDaily : freeDaily;
  const key = `enhancer:daily:${params.userId}`;

  const decision = hasCustomRateLimiter
    ? await activeRateLimiter.consume(key, dailyLimit, ENHANCER_DAILY_WINDOW_MS)
    : await consumeDistributedRateLimit({
        key,
        limit: dailyLimit,
        windowMs: ENHANCER_DAILY_WINDOW_MS,
        failPolicy: 'closed',
        serverEnv: params.serverEnv,
        context: params.context,
        inMemoryFallback: activeRateLimiter,
      });

  if (!decision.allowed) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil(((decision.resetAt ?? Date.now() + ENHANCER_DAILY_WINDOW_MS) - Date.now()) / 1000),
    );

    const resetHours = Math.max(1, Math.ceil(retryAfterSeconds / 3600));

    throw new ApiError(`Daily prompt enhancement limit reached. It resets in ${resetHours} hours.`, {
      status: 429,
      code: 'enhancer_daily_limit_exceeded',
      isRetryable: false,
      provider: 'ORIX AI',
      retryAfterSeconds,
    });
  }
}

export async function enforceUserGatewayLimits(
  userId: string,
  endpoint: GatewayEndpoint,
  serverEnv?: unknown,
  options?: { planTier?: PlanTier; skipRateLimit?: boolean },
) {
  const maxConcurrent = parsePositiveInt(
    readServerEnvVar('ORIX_AI_MAX_CONCURRENT_PER_USER', serverEnv),
    DEFAULT_MAX_CONCURRENT_PER_USER,
  );

  if (!options?.skipRateLimit) {
    await consumePlanRateLimit(userId, endpoint, serverEnv, options?.planTier ?? 'free');
  }

  return acquireConcurrencySlot(userId, maxConcurrent);
}

function selectOrderedTargets(targets: ResolvedGatewayTarget[]): ResolvedGatewayTarget[] {
  const now = Date.now();
  const healthy: ResolvedGatewayTarget[] = [];
  const cooledDown: ResolvedGatewayTarget[] = [];

  for (const target of targets) {
    if (healthTracker.isOpen(target.providerId, now)) {
      cooledDown.push(target);
    } else {
      healthy.push(target);
    }
  }

  return [...healthy, ...cooledDown];
}

function isPreContentStreamPart(part: unknown): boolean {
  if (!part || typeof part !== 'object') {
    return false;
  }

  const type = (part as { type?: unknown }).type;

  return (
    type === 'start' ||
    type === 'stream-start' ||
    type === 'start-step' ||
    type === 'response-metadata' ||
    type === 'ping'
  );
}

function extractTextDeltaFromPart(part: unknown): string | null {
  if (!part || typeof part !== 'object') {
    return null;
  }

  const record = part as { type?: unknown; text?: unknown; delta?: unknown };

  if (record.type !== 'text-delta') {
    return null;
  }

  if (typeof record.text === 'string') {
    return record.text;
  }

  if (typeof record.delta === 'string') {
    return record.delta;
  }

  return null;
}

function isClientSafePassthroughToolError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }

  const name = error instanceof Error ? error.name : '';

  return (
    name === 'AI_ToolChoiceViolationError' ||
    name === 'AI_InvalidToolInputError' ||
    name === 'AI_NoSuchToolError' ||
    name === 'ToolChoiceViolationError' ||
    name === 'InvalidToolInputError' ||
    name === 'NoSuchToolError'
  );
}

async function sleepWithAbort(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (delayMs <= 0) {
    return;
  }

  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError');
  }

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);

    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError'));
    };

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function readWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError');
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError'));
    };

    signal.addEventListener('abort', onAbort, { once: true });

    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

export interface StreamTextLike {
  stream: ReadableStream<any>;
  textStream?: ReadableStream<string>;
  totalUsage?: PromiseLike<unknown>;
}

export interface ExecuteGatewayStreamOptions<TResult extends StreamTextLike = StreamTextLike> {
  userId: string;
  endpoint: GatewayEndpoint;
  requestId?: string;
  serverEnv?: unknown;
  policyId?: GatewayRoutePolicyId;
  planTier?: PlanTier;
  tier?: AutoPilotTier;
  routingSource?: string;
  skipRateLimit?: boolean;
  abortSignal?: AbortSignal;
  connectTimeoutMs?: number;
  sameProviderRetries?: number;
  createAttempt: (ctx: {
    model: LanguageModel;
    target: ResolvedGatewayTarget;
    abortSignal: AbortSignal;
    hasFallbackTarget: boolean;
    hasEmittedModelOutput: () => boolean;
  }) => Promise<TResult> | TResult;
  onUsage?: (metadata: GatewayUsageMetadata) => void;
  onOutputChunk?: (chunk: unknown) => void;
}

export interface GatewayStreamExecutionResult<TResult extends StreamTextLike = StreamTextLike> {
  stream: ReadableStream<any>;
  textStream: ReadableStream<string>;
  target: ResolvedGatewayTarget;
  requestId: string;
  fallbackUsed: boolean;
  rawResult: TResult;
}

/**
 * Executes a streaming AI request through ORIX's managed provider chain (DeepSeek V3 -> Qwen Turbo).
 * Guarantees pre-stream failover only: once any model output or tool chunk has started streaming,
 * providers are never switched mid-response.
 */
function resolveConnectTimeoutMs(
  target: Pick<ResolvedGatewayTarget, 'providerId' | 'modelId'>,
  options: { explicitTimeoutMs?: number; serverEnv?: unknown; tier?: AutoPilotTier },
): number {
  if (
    typeof options.explicitTimeoutMs === 'number' &&
    Number.isFinite(options.explicitTimeoutMs) &&
    options.explicitTimeoutMs > 0
  ) {
    return Math.floor(options.explicitTimeoutMs);
  }

  const envRaw = readServerEnvVar('ORIX_AI_CONNECT_TIMEOUT_MS', options.serverEnv);

  if (envRaw) {
    const parsed = Number.parseInt(envRaw, 10);

    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }

  const isReasoningTarget =
    isReasoningModel(target.modelId) ||
    (target.providerId === 'deepseek' && resolveDeepSeekThinkingType(options.serverEnv, options.tier) === 'enabled');

  return isReasoningTarget ? DEFAULT_REASONING_CONNECT_TIMEOUT_MS : DEFAULT_CONNECT_TIMEOUT_MS;
}

export async function executeGatewayStream<TResult extends StreamTextLike = StreamTextLike>(
  options: ExecuteGatewayStreamOptions<TResult>,
): Promise<GatewayStreamExecutionResult<TResult>> {
  const requestId = options.requestId ?? crypto.randomUUID();
  const startedAt = Date.now();
  const configuredTargets = resolveGatewayTargets(options.serverEnv, options.policyId ?? 'mvp_default');

  if (configuredTargets.length === 0) {
    throw new ApiError('ORIX AI service is not configured. Please configure server AI credentials and try again.', {
      status: 503,
      code: 'ai_gateway_not_configured',
      isRetryable: false,
      provider: 'ORIX AI',
    });
  }

  if (options.abortSignal?.aborted) {
    throw new RequestAbortedError();
  }

  const releaseConcurrency = await enforceUserGatewayLimits(options.userId, options.endpoint, options.serverEnv, {
    planTier: options.planTier,
    skipRateLimit: options.skipRateLimit,
  });

  const targets = selectOrderedTargets(configuredTargets);
  const primaryProviderId = configuredTargets[0].providerId;

  let primaryErrorCategory: GatewayErrorCategory | undefined;
  let lastNormalizedError: ReturnType<typeof normalizeGatewayError> | undefined;
  let sameTargetRetries = 0;

  try {
    for (let attemptIndex = 0; attemptIndex < targets.length; attemptIndex++) {
      const target = targets[attemptIndex];
      const fallbackUsed = attemptIndex > 0 || target.providerId !== primaryProviderId;
      const attemptAbort = new AbortController();

      const attemptSignal = options.abortSignal
        ? AbortSignal.any([options.abortSignal, attemptAbort.signal])
        : attemptAbort.signal;

      const connectTimeoutMs = resolveConnectTimeoutMs(target, {
        explicitTimeoutMs: options.connectTimeoutMs,
        serverEnv: options.serverEnv,
        tier: options.tier,
      });

      const connectTimer = setTimeout(() => {
        attemptAbort.abort(new DOMException('AI provider connect timeout.', 'TimeoutError'));
      }, connectTimeoutMs);

      let reader: ReadableStreamDefaultReader<any> | undefined;
      let attemptEmittedModelOutput = false;

      try {
        const rawModel = getManagedAdapter(target.providerId).createModel(target);

        const model: LanguageModel =
          typeof rawModel === 'string'
            ? rawModel
            : (() => {
                const normalizedModel = wrapLanguageModel({ model: rawModel, middleware: [] });
                return {
                  ...normalizedModel,
                  specificationVersion: normalizedModel.specificationVersion,
                  provider: normalizedModel.provider,
                  modelId: normalizedModel.modelId,
                  supportedUrls: normalizedModel.supportedUrls,
                  doGenerate: normalizedModel.doGenerate.bind(normalizedModel),
                  async doStream(streamParams) {
                    const streamResult = await normalizedModel.doStream(streamParams);
                    const upstreamReader = streamResult.stream.getReader();

                    const instrumentedStream = new ReadableStream({
                      async pull(controller) {
                        const { done, value } = await upstreamReader.read();

                        if (done) {
                          upstreamReader.releaseLock();
                          controller.close();

                          return;
                        }

                        if (
                          value &&
                          typeof value === 'object' &&
                          [
                            'text-delta',
                            'reasoning-delta',
                            'tool-input-start',
                            'tool-input-delta',
                            'tool-call',
                            'tool-result',
                          ].includes(String((value as { type?: unknown }).type ?? ''))
                        ) {
                          attemptEmittedModelOutput = true;
                          options.onOutputChunk?.(value);
                        }

                        controller.enqueue(value);
                      },
                      async cancel(reason) {
                        await upstreamReader.cancel(reason).catch(() => undefined);
                      },
                    });

                    return { ...streamResult, stream: instrumentedStream };
                  },
                } as LanguageModel;
              })();
        const rawResult = await readWithAbort(
          Promise.resolve(
            options.createAttempt({
              model,
              target,
              abortSignal: attemptSignal,
              hasFallbackTarget: attemptIndex + 1 < targets.length,
              hasEmittedModelOutput: () => attemptEmittedModelOutput,
            }),
          ),
          attemptSignal,
        );

        reader = rawResult.stream.getReader();

        const preContentBuffer: any[] = [];

        let firstCommittedPart: any = null;
        let sawPreStreamTerminalFinish = false;

        while (true) {
          const { done, value } = await readWithAbort(reader.read(), attemptSignal);

          if (done) {
            sawPreStreamTerminalFinish = preContentBuffer.length === 0;
            break;
          }

          if (value && typeof value === 'object' && (value as { type?: unknown }).type === 'error') {
            throw (value as { error?: unknown }).error ?? new Error('Provider emitted pre-stream error');
          }

          if (isPreContentStreamPart(value)) {
            preContentBuffer.push(value);
            continue;
          }

          firstCommittedPart = value;
          break;
        }

        clearTimeout(connectTimer);

        if (sawPreStreamTerminalFinish || firstCommittedPart === null) {
          throw new Error('Invalid JSON response: provider closed stream with empty response');
        }

        const initialQueue = [...preContentBuffer, firstCommittedPart];
        const committedReader = reader;
        reader = undefined;

        let finalized = false;

        let capturedUsage = {
          inputTokens: null as number | null,
          outputTokens: null as number | null,
          totalTokens: null as number | null,
          cacheReadTokens: null as number | null,
          cacheMissTokens: null as number | null,
        };

        const captureFromPart = (part: unknown) => {
          if (part && typeof part === 'object' && (part as { type?: unknown }).type === 'finish') {
            const p = part as { totalUsage?: unknown; usage?: unknown; providerMetadata?: unknown };
            capturedUsage = extractTokenUsageFromResult(p.totalUsage ?? p.usage, p.providerMetadata);
          }
        };

        const finalize = async (status: GatewayUsageMetadata['status']) => {
          if (finalized) {
            return;
          }

          finalized = true;
          releaseConcurrency();

          if (status === 'success' && capturedUsage.totalTokens === null && rawResult.totalUsage !== undefined) {
            try {
              const awaitedUsage = await rawResult.totalUsage;
              capturedUsage = extractTokenUsageFromResult(awaitedUsage);
            } catch {
              // Never fabricate usage numbers if upstream failed to supply them.
            }
          }

          if (status === 'success') {
            healthTracker.recordSuccess(target.providerId);
          }

          const metadata: GatewayUsageMetadata = {
            requestId,
            userId: options.userId,
            endpoint: options.endpoint,
            provider: target.providerId,
            model: target.modelId,
            inputTokens: capturedUsage.inputTokens,
            outputTokens: capturedUsage.outputTokens,
            totalTokens: capturedUsage.totalTokens,
            cacheReadTokens: capturedUsage.cacheReadTokens,
            cacheMissTokens: capturedUsage.cacheMissTokens,
            durationMs: Date.now() - startedAt,
            status,
            fallbackUsed,
            ...(options.tier !== undefined ? { tier: options.tier } : {}),
            ...(options.routingSource ? { routingSource: options.routingSource } : {}),
            ...(fallbackUsed ? { primaryProvider: primaryProviderId, primaryErrorCategory } : {}),
            timestamp: new Date().toISOString(),
          };

          recordGatewayUsage(metadata);
          options.onUsage?.(metadata);
        };

        for (const bufferedPart of initialQueue) {
          captureFromPart(bufferedPart);
        }

        let initialOffset = 0;

        const wrappedStream = new ReadableStream<any>({
          async pull(controller) {
            if (initialOffset < initialQueue.length) {
              const part = initialQueue[initialOffset++];
              controller.enqueue(part);

              return;
            }

            try {
              const { done, value } = await committedReader.read();

              if (done) {
                committedReader.releaseLock();
                await finalize(options.abortSignal?.aborted ? 'aborted' : 'success');
                controller.close();

                return;
              }

              if (value && typeof value === 'object' && (value as { type?: unknown }).type === 'error') {
                const rawStreamErr = (value as { error?: unknown }).error;
                const normalizedMidErr = normalizeGatewayError(rawStreamErr);

                if (normalizedMidErr.category !== 'aborted' && shouldAttemptFallback(normalizedMidErr)) {
                  healthTracker.recordRetryableFailure(target.providerId);
                }

                await finalize(normalizedMidErr.category === 'aborted' ? 'aborted' : 'error');

                const safeErr = isClientSafePassthroughToolError(rawStreamErr)
                  ? rawStreamErr
                  : toSafeGatewayApiError(normalizedMidErr);

                controller.enqueue({ type: 'error', error: safeErr });
                committedReader.releaseLock();
                controller.close();

                return;
              }

              captureFromPart(value);
              controller.enqueue(value);
            } catch (streamReadError) {
              const normalizedMidErr = normalizeGatewayError(streamReadError);
              await finalize(normalizedMidErr.category === 'aborted' ? 'aborted' : 'error');
              committedReader.releaseLock();
              controller.enqueue({
                type: 'error',
                error: isClientSafePassthroughToolError(streamReadError)
                  ? streamReadError
                  : toSafeGatewayApiError(normalizedMidErr),
              });
              controller.close();
            }
          },
          async cancel(reason) {
            attemptAbort.abort(reason);
            await finalize(options.abortSignal?.aborted ? 'aborted' : 'error');
            await committedReader.cancel(reason).catch(() => undefined);
          },
        });

        let textStreamCache: ReadableStream<string> | undefined;

        const getTextStream = () => {
          if (textStreamCache) {
            return textStreamCache;
          }

          const streamReader = wrappedStream.getReader();

          textStreamCache = new ReadableStream<string>({
            async pull(controller) {
              while (true) {
                const { done, value } = await streamReader.read();

                if (done) {
                  streamReader.releaseLock();
                  controller.close();

                  return;
                }

                if (value && typeof value === 'object' && (value as { type?: unknown }).type === 'error') {
                  streamReader.releaseLock();

                  const err = (value as { error?: unknown }).error;
                  controller.error(err instanceof Error ? err : toSafeGatewayApiError(normalizeGatewayError(err)));

                  return;
                }

                const delta = extractTextDeltaFromPart(value);

                if (delta !== null && delta.length > 0) {
                  controller.enqueue(delta);
                  return;
                }
              }
            },
            async cancel(reason) {
              await streamReader.cancel(reason).catch(() => undefined);
            },
          });

          return textStreamCache;
        };

        return {
          stream: wrappedStream,
          get textStream() {
            return getTextStream();
          },
          target,
          requestId,
          fallbackUsed,
          rawResult,
        };
      } catch (attemptError) {
        clearTimeout(connectTimer);

        if (reader) {
          await Promise.race([
            reader.cancel(attemptError).catch(() => undefined),
            new Promise((resolve) => setTimeout(resolve, 25)),
          ]);
        }

        if (options.abortSignal?.aborted) {
          const abortMetadata: GatewayUsageMetadata = {
            requestId,
            userId: options.userId,
            endpoint: options.endpoint,
            provider: target.providerId,
            model: target.modelId,
            inputTokens: null,
            outputTokens: null,
            totalTokens: null,
            cacheReadTokens: null,
            durationMs: Date.now() - startedAt,
            status: 'aborted',
            fallbackUsed,
            ...(options.tier !== undefined ? { tier: options.tier } : {}),
            ...(options.routingSource ? { routingSource: options.routingSource } : {}),
            ...(fallbackUsed ? { primaryProvider: primaryProviderId, primaryErrorCategory } : {}),
            timestamp: new Date().toISOString(),
          };
          recordGatewayUsage(abortMetadata);
          options.onUsage?.(abortMetadata);
          throw new RequestAbortedError();
        }

        const normalized = normalizeGatewayError(attemptError);
        lastNormalizedError = normalized;

        const hasNextTarget = attemptIndex + 1 < targets.length;
        const maxSameProviderRetries = options.sameProviderRetries ?? 1;
        const canFallbackOrRetry = shouldAttemptFallback(normalized) && !attemptEmittedModelOutput;

        const canRetrySameProvider =
          canFallbackOrRetry && !hasNextTarget && targets.length === 1 && sameTargetRetries < maxSameProviderRetries;

        if (shouldAttemptFallback(normalized) && !canRetrySameProvider) {
          healthTracker.recordRetryableFailure(target.providerId);
        }

        logger.warn(
          'Gateway provider attempt failed',
          JSON.stringify({
            requestId,
            provider: target.providerId,
            category: normalized.category,
            retryable: normalized.retryable,
            retryingSameProvider: canRetrySameProvider,
            reason: normalized.safeReason,
          }),
        );

        if (canFallbackOrRetry && hasNextTarget) {
          primaryErrorCategory ??= normalized.category;
          sameTargetRetries = 0;
          continue;
        }

        if (canRetrySameProvider) {
          sameTargetRetries += 1;
          await sleepWithAbort(DEFAULT_SAME_PROVIDER_RETRY_DELAY_MS, options.abortSignal);
          attemptIndex -= 1;
          continue;
        }

        const errMetadata: GatewayUsageMetadata = {
          requestId,
          userId: options.userId,
          endpoint: options.endpoint,
          provider: target.providerId,
          model: target.modelId,
          inputTokens: null,
          outputTokens: null,
          totalTokens: null,
          cacheReadTokens: null,
          durationMs: Date.now() - startedAt,
          status: normalized.category === 'aborted' ? 'aborted' : 'error',
          fallbackUsed,
          ...(options.tier !== undefined ? { tier: options.tier } : {}),
          ...(options.routingSource ? { routingSource: options.routingSource } : {}),
          ...(fallbackUsed ? { primaryProvider: primaryProviderId, primaryErrorCategory } : {}),
          timestamp: new Date().toISOString(),
        };

        recordGatewayUsage(errMetadata);
        options.onUsage?.(errMetadata);

        throw toSafeGatewayApiError(normalized);
      }
    }

    throw toSafeGatewayApiError(
      lastNormalizedError ?? {
        category: 'provider_unavailable',
        statusCode: 503,
        retryable: true,
        userMessage: 'ORIX AI is temporarily unavailable. Please try again.',
        safeReason: 'No healthy AI providers available',
      },
    );
  } catch (error) {
    releaseConcurrency();
    throw error;
  }
}

export interface ExecuteGatewayGenerateOptions<TResult = unknown> {
  userId: string;
  endpoint: GatewayEndpoint;
  requestId?: string;
  serverEnv?: unknown;
  policyId?: GatewayRoutePolicyId;
  planTier?: PlanTier;
  tier?: AutoPilotTier;
  routingSource?: string;
  skipRateLimit?: boolean;
  abortSignal?: AbortSignal;
  timeoutMs?: number;
  createAttempt: (ctx: {
    model: LanguageModel;
    target: ResolvedGatewayTarget;
    abortSignal: AbortSignal;
  }) => Promise<TResult>;
  onUsage?: (metadata: GatewayUsageMetadata) => void;
}

export interface GatewayGenerateExecutionResult<TResult = unknown> {
  result: TResult;
  target: ResolvedGatewayTarget;
  requestId: string;
  fallbackUsed: boolean;
}

/**
 * Executes a non-streaming AI generation call (e.g., `/api/llmcall`, summary, context selection)
 * with server-side DeepSeek V3 -> Qwen Turbo failover and telemetry.
 */
export async function executeGatewayGenerate<TResult = unknown>(
  options: ExecuteGatewayGenerateOptions<TResult>,
): Promise<GatewayGenerateExecutionResult<TResult>> {
  const requestId = options.requestId ?? crypto.randomUUID();
  const startedAt = Date.now();
  const configuredTargets = resolveGatewayTargets(options.serverEnv, options.policyId ?? 'mvp_default');

  if (configuredTargets.length === 0) {
    throw new ApiError('ORIX AI service is not configured. Please configure server AI credentials and try again.', {
      status: 503,
      code: 'ai_gateway_not_configured',
      isRetryable: false,
      provider: 'ORIX AI',
    });
  }

  if (options.abortSignal?.aborted) {
    throw new RequestAbortedError();
  }

  const releaseConcurrency = await enforceUserGatewayLimits(options.userId, options.endpoint, options.serverEnv, {
    planTier: options.planTier,
    skipRateLimit: options.skipRateLimit,
  });

  const targets = selectOrderedTargets(configuredTargets);
  const primaryProviderId = configuredTargets[0].providerId;

  let primaryErrorCategory: GatewayErrorCategory | undefined;

  try {
    for (let attemptIndex = 0; attemptIndex < targets.length; attemptIndex++) {
      const target = targets[attemptIndex];
      const fallbackUsed = attemptIndex > 0 || target.providerId !== primaryProviderId;
      const attemptAbort = new AbortController();

      const attemptSignal = options.abortSignal
        ? AbortSignal.any([options.abortSignal, attemptAbort.signal])
        : attemptAbort.signal;

      const timeoutMs = resolveConnectTimeoutMs(target, {
        explicitTimeoutMs: options.timeoutMs,
        serverEnv: options.serverEnv,
        tier: options.tier,
      });

      const timer = setTimeout(() => {
        attemptAbort.abort(new DOMException('AI provider request timed out.', 'TimeoutError'));
      }, timeoutMs);

      try {
        const model = getManagedAdapter(target.providerId).createModel(target);

        const result = await readWithAbort(
          options.createAttempt({ model, target, abortSignal: attemptSignal }),
          attemptSignal,
        );

        clearTimeout(timer);
        healthTracker.recordSuccess(target.providerId);

        const usageSource =
          (result as { totalUsage?: unknown; usage?: unknown } | null)?.totalUsage ??
          (result as { usage?: unknown } | null)?.usage;

        const usageProviderMeta = (result as { providerMetadata?: unknown } | null)?.providerMetadata;

        const usage = extractTokenUsageFromResult(usageSource, usageProviderMeta);

        const metadata: GatewayUsageMetadata = {
          requestId,
          userId: options.userId,
          endpoint: options.endpoint,
          provider: target.providerId,
          model: target.modelId,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          totalTokens: usage.totalTokens,
          cacheReadTokens: usage.cacheReadTokens,
          cacheMissTokens: usage.cacheMissTokens,
          durationMs: Date.now() - startedAt,
          status: 'success',
          fallbackUsed,
          ...(options.tier !== undefined ? { tier: options.tier } : {}),
          ...(options.routingSource ? { routingSource: options.routingSource } : {}),
          ...(fallbackUsed ? { primaryProvider: primaryProviderId, primaryErrorCategory } : {}),
          timestamp: new Date().toISOString(),
        };

        recordGatewayUsage(metadata);
        options.onUsage?.(metadata);

        return {
          result,
          target,
          requestId,
          fallbackUsed,
        };
      } catch (attemptError) {
        clearTimeout(timer);

        if (options.abortSignal?.aborted) {
          const abortMetadata: GatewayUsageMetadata = {
            requestId,
            userId: options.userId,
            endpoint: options.endpoint,
            provider: target.providerId,
            model: target.modelId,
            inputTokens: null,
            outputTokens: null,
            totalTokens: null,
            cacheReadTokens: null,
            durationMs: Date.now() - startedAt,
            status: 'aborted',
            fallbackUsed,
            ...(options.tier !== undefined ? { tier: options.tier } : {}),
            ...(options.routingSource ? { routingSource: options.routingSource } : {}),
            ...(fallbackUsed ? { primaryProvider: primaryProviderId, primaryErrorCategory } : {}),
            timestamp: new Date().toISOString(),
          };
          recordGatewayUsage(abortMetadata);
          options.onUsage?.(abortMetadata);
          throw new RequestAbortedError();
        }

        const normalized = normalizeGatewayError(attemptError);

        if (shouldAttemptFallback(normalized)) {
          healthTracker.recordRetryableFailure(target.providerId);
        }

        logger.warn(
          'Gateway generate attempt failed',
          JSON.stringify({
            requestId,
            provider: target.providerId,
            category: normalized.category,
            retryable: normalized.retryable,
            reason: normalized.safeReason,
          }),
        );

        if (shouldAttemptFallback(normalized) && attemptIndex + 1 < targets.length) {
          primaryErrorCategory ??= normalized.category;
          continue;
        }

        const errMetadata: GatewayUsageMetadata = {
          requestId,
          userId: options.userId,
          endpoint: options.endpoint,
          provider: target.providerId,
          model: target.modelId,
          inputTokens: null,
          outputTokens: null,
          totalTokens: null,
          cacheReadTokens: null,
          durationMs: Date.now() - startedAt,
          status: normalized.category === 'aborted' ? 'aborted' : 'error',
          fallbackUsed,
          ...(options.tier !== undefined ? { tier: options.tier } : {}),
          ...(options.routingSource ? { routingSource: options.routingSource } : {}),
          ...(fallbackUsed ? { primaryProvider: primaryProviderId, primaryErrorCategory } : {}),
          timestamp: new Date().toISOString(),
        };

        recordGatewayUsage(errMetadata);
        options.onUsage?.(errMetadata);

        throw toSafeGatewayApiError(normalized);
      }
    }

    throw new ApiError('ORIX AI is temporarily unavailable. Please try again.', {
      status: 503,
      code: 'provider_unavailable',
      isRetryable: true,
      provider: 'ORIX AI',
    });
  } finally {
    releaseConcurrency();
  }
}
