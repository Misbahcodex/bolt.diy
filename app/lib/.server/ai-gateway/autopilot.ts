import { generateText } from 'ai';
import { getGatewayProviderOptions, readServerEnvVar, resolveGatewayTargets } from './providers';
import { executeGatewayGenerate } from './router';
import { extractTokenUsageFromResult } from './telemetry';
import type { AutoPilotTier, GatewayRoutePolicyId, ManagedProviderId, PlanTier } from './types';
import { ApiError, RequestAbortedError } from '~/lib/.server/api/errors';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('ai-gateway.autopilot');

export type AutoPilotRoutingSource =
  'pre-filter' | 'classifier' | 'classifier_fallback' | 'explicit' | 'free_tier_cap' | 'turn-continuation';

export interface AutoPilotPreFilterInput {
  promptText: string;
  fileCount: number;
  chatMode?: 'discuss' | 'build';
  requestedTier?: AutoPilotTier;
  deepReasoning?: boolean;
  isContinuation?: boolean;
}

export interface AutoPilotPreFilterResult {
  decided: boolean;
  tier?: AutoPilotTier;
  source?: 'pre-filter' | 'explicit';
  reason: string;
  wordCount: number;
  fileCount: number;
}

export interface AutoPilotClassifierUsage {
  provider: ManagedProviderId;
  model: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheReadTokens: number | null;
  cacheMissTokens?: number | null;
}

export interface AutoPilotRoutingDecision {
  tier: AutoPilotTier;
  policyId: GatewayRoutePolicyId;
  tierCredits: number;
  planTier: PlanTier;
  source: AutoPilotRoutingSource;
  reason: string;
  tierCappedFrom?: AutoPilotTier;
  wordCount: number;
  fileCount: number;
  classifierUsage?: AutoPilotClassifierUsage;
  classifierErrorCategory?: string;
}

export const DEFAULT_TIER_CREDIT_COSTS: Record<AutoPilotTier, number> = {
  1: 1,
  2: 2,
  3: 5,
};

const TIER_1_SIMPLE_KEYWORDS = [
  'hi',
  'hello',
  'hey',
  'thanks',
  'thank you',
  'explain',
  'what is',
  'what does',
  'how does',
  'how do i',
  'summarize',
  'summary',
  'rename',
  'typo',
  'fix text',
  'change text',
  'update copy',
  'change color',
  'font size',
  'padding',
  'margin',
  'comment',
  'docstring',
  'readme',
];

const TIER_3_COMPLEX_KEYWORDS = [
  'architecture',
  'refactor',
  'migration',
  'database schema',
  'postgresql',
  'postgres',
  'row level security',
  'rls',
  'authentication',
  'oauth',
  'security audit',
  'vulnerability',
  'race condition',
  'concurrency',
  'payment',
  'stripe',
  'paddle',
  'billing',
  'checkout',
  'websocket',
  'algorithm',
  'state machine',
  'deep reasoning',
  'memory leak',
  'full-stack',
  'fullstack',
];

const BUILD_ACTION_KEYWORDS = ['build ', 'create ', 'generate ', 'implement ', 'scaffold ', 'develop ', 'redesign '];

function stripPromptHeaders(raw: string): string {
  return raw
    .replace(/\[(?:Model|Provider):[^\]]*\]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function countWords(text: string): number {
  if (!text) {
    return 0;
  }

  return text.split(/\s+/).filter(Boolean).length;
}

function containsKeyword(normalizedLowerText: string, keywords: readonly string[]): boolean {
  return keywords.some((kw) => {
    if (kw.includes(' ')) {
      return normalizedLowerText.includes(kw);
    }

    const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    return new RegExp(`\\b${escaped}\\b`, 'i').test(normalizedLowerText);
  });
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) {
    return fallback;
  }

  const parsed = Number.parseInt(raw, 10);

  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function getAutoPilotTierCreditCost(tier: AutoPilotTier, serverEnv?: unknown): number {
  const raw = readServerEnvVar(`ORIX_TIER_${tier}_CREDITS`, serverEnv);

  if (raw) {
    const parsed = Number(raw);

    if (Number.isFinite(parsed) && parsed > 0) {
      return Number(parsed.toFixed(4));
    }
  }

  return DEFAULT_TIER_CREDIT_COSTS[tier];
}

/**
 * Step 1: Deterministic rule-based pre-filter -> Tier 1 at zero token cost when confident.
 * Evaluates word count, workspace file count, and keyword lists.
 */
export function evaluateAutoPilotPreFilter(
  input: AutoPilotPreFilterInput,
  serverEnv?: unknown,
): AutoPilotPreFilterResult {
  const cleanText = stripPromptHeaders(input.promptText);
  const lower = cleanText.toLowerCase();
  const wordCount = countWords(cleanText);
  const fileCount = Math.max(0, Math.floor(input.fileCount));

  if (input.deepReasoning === true || input.requestedTier === 3) {
    return {
      decided: true,
      tier: 3,
      source: 'explicit',
      reason: 'explicit_tier_3_request',
      wordCount,
      fileCount,
    };
  }

  if (input.requestedTier === 1 || input.requestedTier === 2) {
    return {
      decided: true,
      tier: input.requestedTier,
      source: 'explicit',
      reason: `explicit_tier_${input.requestedTier}_request`,
      wordCount,
      fileCount,
    };
  }

  const maxSimpleWords = parsePositiveInt(readServerEnvVar('ORIX_AUTOPILOT_TIER1_MAX_WORDS', serverEnv), 20);
  const maxSimpleFiles = parsePositiveInt(readServerEnvVar('ORIX_AUTOPILOT_TIER1_MAX_FILES', serverEnv), 5);

  const hasTier3Keyword = containsKeyword(lower, TIER_3_COMPLEX_KEYWORDS);

  if (hasTier3Keyword) {
    return {
      decided: false,
      reason: 'complex_keyword_detected',
      wordCount,
      fileCount,
    };
  }

  const hasTier1Keyword = containsKeyword(lower, TIER_1_SIMPLE_KEYWORDS);
  const hasBuildVerb = BUILD_ACTION_KEYWORDS.some((kw) => lower.includes(kw));

  // Simple greetings, Q&A, explanations, and tiny text/CSS tweaks -> Tier 1 at zero token cost
  if (hasTier1Keyword && wordCount <= maxSimpleWords * 2 && fileCount <= maxSimpleFiles * 2 && !hasBuildVerb) {
    return {
      decided: true,
      tier: 1,
      source: 'pre-filter',
      reason: 'simple_keyword_match',
      wordCount,
      fileCount,
    };
  }

  // Discuss mode short messages without complex keywords -> Tier 1 at zero token cost
  if (input.chatMode === 'discuss' && wordCount <= maxSimpleWords && fileCount <= maxSimpleFiles) {
    return {
      decided: true,
      tier: 1,
      source: 'pre-filter',
      reason: 'short_discuss_turn',
      wordCount,
      fileCount,
    };
  }

  // Trivial short non-complex prompts with tiny or empty workspace -> Tier 1 at zero token cost
  if (wordCount > 0 && wordCount <= 5 && fileCount <= maxSimpleFiles && !hasBuildVerb) {
    return {
      decided: true,
      tier: 1,
      source: 'pre-filter',
      reason: 'trivial_short_prompt',
      wordCount,
      fileCount,
    };
  }

  // Mid-turn continuations (e.g. tool output round-trips) with no complex prompt text -> Tier 1/2 without re-classifying
  if (input.isContinuation) {
    return {
      decided: true,
      tier: 2,
      source: 'pre-filter',
      reason: 'continuation_turn',
      wordCount,
      fileCount,
    };
  }

  return {
    decided: false,
    reason: 'undecided',
    wordCount,
    fileCount,
  };
}

function parseClassifierTier(rawText: string): AutoPilotTier | null {
  const trimmed = rawText.trim();

  if (!trimmed) {
    return null;
  }

  // Try JSON payload first (e.g. {"tier": 2})
  const jsonMatch = trimmed.match(/\{[\s\S]*?"tier"\s*:\s*([123])[\s\S]*?\}/);

  if (jsonMatch) {
    return Number(jsonMatch[1]) as AutoPilotTier;
  }

  const standaloneMatch = trimmed.match(/\b([123])\b/);

  if (standaloneMatch) {
    return Number(standaloneMatch[1]) as AutoPilotTier;
  }

  return null;
}

export interface ClassifierOutcome {
  tier: AutoPilotTier;
  source: 'classifier' | 'classifier_fallback';
  reason: string;
  usage?: AutoPilotClassifierUsage;
  errorCategory?: string;
}

/**
 * Step 2: Lightweight intent classifier using the cheapest configured Tier-1 model.
 * Only called when pre-filter is undecided. Fails safe to Tier 2 on any error.
 */
export async function classifyAutoPilotIntent(params: {
  promptText: string;
  wordCount: number;
  fileCount: number;
  chatMode?: 'discuss' | 'build';
  userId: string;
  requestId?: string;
  serverEnv?: unknown;
  abortSignal?: AbortSignal;
}): Promise<ClassifierOutcome> {
  if (readServerEnvVar('ORIX_AUTOPILOT_CLASSIFIER', params.serverEnv)?.toLowerCase() === 'disabled') {
    return {
      tier: 2,
      source: 'classifier_fallback',
      reason: 'classifier_disabled_default_tier_2',
    };
  }

  const targets = resolveGatewayTargets(params.serverEnv, 'tier_1');

  if (targets.length === 0) {
    return {
      tier: 2,
      source: 'classifier_fallback',
      reason: 'no_classifier_target_fallback_tier_2',
    };
  }

  const snippet = stripPromptHeaders(params.promptText).slice(0, 1200);
  const timeoutMs = parsePositiveInt(readServerEnvVar('ORIX_CLASSIFIER_TIMEOUT_MS', params.serverEnv), 4000);

  try {
    const exec = await executeGatewayGenerate({
      userId: params.userId,
      endpoint: 'internal',
      requestId: params.requestId ? `${params.requestId}-clf` : undefined,
      serverEnv: params.serverEnv,
      policyId: 'tier_1',
      tier: 1,
      routingSource: 'classifier',
      skipRateLimit: true,
      timeoutMs,
      abortSignal: params.abortSignal,
      createAttempt: ({ model, target, abortSignal }) =>
        generateText({
          model,
          system:
            'You are ORIX Auto-Pilot intent classifier. Output ONLY JSON {"tier":1|2|3}. ' +
            'Tier 1: simple Q&A, copy/CSS tweak, small single-file edit. ' +
            'Tier 2: standard multi-file UI/component feature or app scaffold. ' +
            'Tier 3: complex system architecture, auth/security, DB schema/migrations, payments, concurrency, or deep multi-file refactor/debug.',
          prompt: `mode=${params.chatMode ?? 'build'} words=${params.wordCount} files=${params.fileCount}\nprompt=${snippet}`,
          maxOutputTokens: 24,
          temperature: 0,
          maxRetries: 0,
          abortSignal,
          providerOptions: getGatewayProviderOptions(target, params.serverEnv, 1),
        }),
    });

    const parsedTier = parseClassifierTier(exec.result.text ?? '');
    const rawUsage = exec.result.totalUsage ?? exec.result.usage;
    const rawMeta = (exec.result as { providerMetadata?: unknown }).providerMetadata;
    const extractedUsage = extractTokenUsageFromResult(rawUsage, rawMeta);
    const inTok = Math.max(0, extractedUsage.inputTokens ?? 0);
    const outTok = Math.max(0, extractedUsage.outputTokens ?? 0);
    const totTok = Math.max(inTok + outTok, extractedUsage.totalTokens ?? 0);

    const usage: AutoPilotClassifierUsage = {
      provider: exec.target.providerId,
      model: exec.target.modelId,
      inputTokens: inTok,
      outputTokens: outTok,
      totalTokens: totTok,
      cacheReadTokens: extractedUsage.cacheReadTokens,
      cacheMissTokens: extractedUsage.cacheMissTokens,
    };

    if (!parsedTier) {
      logger.warn('Auto-Pilot classifier returned unparseable output; falling back to Tier 2');
      return {
        tier: 2,
        source: 'classifier_fallback',
        reason: 'classifier_parse_fallback_tier_2',
        usage,
      };
    }

    return {
      tier: parsedTier,
      source: 'classifier',
      reason: `classifier_selected_tier_${parsedTier}`,
      usage,
    };
  } catch (error) {
    if (error instanceof RequestAbortedError || params.abortSignal?.aborted) {
      throw error;
    }

    const category = error instanceof ApiError ? error.code : 'classifier_error';
    logger.warn(
      `Auto-Pilot classifier failed (${category}); failing safe to Tier 2`,
      error instanceof Error ? error.message : String(error),
    );

    return {
      tier: 2,
      source: 'classifier_fallback',
      reason: 'classifier_error_fallback_tier_2',
      errorCategory: category,
    };
  }
}

export function tierToPolicyId(tier: AutoPilotTier): GatewayRoutePolicyId {
  if (tier === 1) {
    return 'tier_1';
  }

  if (tier === 3) {
    return 'tier_3';
  }

  return 'tier_2';
}

/**
 * Full Auto-Pilot decision pipeline:
 * 1) Rule-based pre-filter -> Tier 1 (or explicit Tier) at 0 token cost
 * 2) Lightweight classifier on cheapest model when undecided (fail-safe -> Tier 2)
 * 3) Server-side Free plan Tier-3 lock (403 on explicit Tier-3, cap to Tier-2 on auto classification)
 */
export async function resolveAutoPilotRoute(params: {
  promptText: string;
  fileCount: number;
  chatMode?: 'discuss' | 'build';
  requestedTier?: AutoPilotTier;
  deepReasoning?: boolean;
  isContinuation?: boolean;
  planTier: PlanTier;
  userId: string;
  requestId?: string;
  serverEnv?: unknown;
  abortSignal?: AbortSignal;
}): Promise<AutoPilotRoutingDecision> {
  const preFilter = evaluateAutoPilotPreFilter(
    {
      promptText: params.promptText,
      fileCount: params.fileCount,
      chatMode: params.chatMode,
      requestedTier: params.requestedTier,
      deepReasoning: params.deepReasoning,
      isContinuation: params.isContinuation,
    },
    params.serverEnv,
  );

  let selectedTier: AutoPilotTier;
  let source: AutoPilotRoutingSource;
  let reason: string;
  let classifierUsage: AutoPilotClassifierUsage | undefined;
  let classifierErrorCategory: string | undefined;

  if (preFilter.decided && preFilter.tier) {
    selectedTier = preFilter.tier;
    source = preFilter.source ?? 'pre-filter';
    reason = preFilter.reason;
  } else {
    const classified = await classifyAutoPilotIntent({
      promptText: params.promptText,
      wordCount: preFilter.wordCount,
      fileCount: preFilter.fileCount,
      chatMode: params.chatMode,
      userId: params.userId,
      requestId: params.requestId,
      serverEnv: params.serverEnv,
      abortSignal: params.abortSignal,
    });
    selectedTier = classified.tier;
    source = classified.source;
    reason = classified.reason;
    classifierUsage = classified.usage;
    classifierErrorCategory = classified.errorCategory;
  }

  // Server-side Free plan Tier-3 lock
  let tierCappedFrom: AutoPilotTier | undefined;

  if (params.planTier === 'free' && selectedTier === 3) {
    if (source === 'explicit') {
      throw new ApiError('Tier 3 Deep Reasoning is locked on the Free plan. Upgrade to Pro to unlock Tier 3 models.', {
        status: 403,
        code: 'tier_3_locked',
        isRetryable: false,
        provider: 'ORIX AI',
      });
    }

    tierCappedFrom = 3;
    selectedTier = 2;
    source = 'free_tier_cap';
    reason = 'free_plan_tier_3_locked';
  }

  return {
    tier: selectedTier,
    policyId: tierToPolicyId(selectedTier),
    tierCredits: getAutoPilotTierCreditCost(selectedTier, params.serverEnv),
    planTier: params.planTier,
    source,
    reason,
    ...(tierCappedFrom ? { tierCappedFrom } : {}),
    wordCount: preFilter.wordCount,
    fileCount: preFilter.fileCount,
    ...(classifierUsage ? { classifierUsage } : {}),
    ...(classifierErrorCategory ? { classifierErrorCategory } : {}),
  };
}
