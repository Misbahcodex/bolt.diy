import type { LanguageModel } from 'ai';

export type ManagedProviderId = 'deepseek' | 'qwen' | 'anthropic' | 'moonshot' | 'zai';

export type AutoPilotTier = 1 | 2 | 3;

export type PlanTier = 'free' | 'pro' | 'enterprise';

export type GatewayRoutePolicyId = 'mvp_default' | 'tier_1' | 'tier_2' | 'tier_3';

export type GatewayEndpoint = '/api/chat' | '/api/llmcall' | '/api/enhancer' | 'internal';

export type GatewayErrorCategory =
  | 'authentication'
  | 'invalid_request'
  | 'content_policy'
  | 'quota_exhausted'
  | 'rate_limit'
  | 'timeout'
  | 'provider_unavailable'
  | 'malformed_response'
  | 'aborted'
  | 'unknown';

export interface GatewayProviderDefinition {
  id: ManagedProviderId;
  displayName: string;
  defaultModel: string;
  defaultBaseUrl?: string;
  envKeyName: string;
  envModelName: string;
  envBaseUrlName?: string;
  maxContextTokens: number;
  maxOutputTokens: number;
  disabled?: boolean;
}

export interface ResolvedGatewayTarget {
  providerId: ManagedProviderId;
  modelId: string;
  baseUrl?: string;
  apiKey: string;
  maxContextTokens: number;
  maxOutputTokens: number;
}

export interface ManagedProviderAdapter {
  readonly id: ManagedProviderId;
  createModel: (target: ResolvedGatewayTarget) => LanguageModel;
}

export interface NormalizedGatewayError {
  category: GatewayErrorCategory;
  statusCode: number;
  retryable: boolean;
  userMessage: string;
  safeReason: string;
}

export interface ProviderHealthSnapshot {
  providerId: ManagedProviderId;
  circuitState: 'closed' | 'open' | 'half-open';
  consecutiveFailures: number;
  lastFailureAt: number | null;
  lastSuccessAt: number | null;
  cooldownUntil: number | null;
}

export interface GatewayUsageMetadata {
  requestId: string;
  userId: string;
  endpoint: GatewayEndpoint;
  provider: ManagedProviderId;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  cacheReadTokens: number | null;
  cacheMissTokens?: number | null;
  durationMs: number;
  status: 'success' | 'error' | 'aborted';
  fallbackUsed: boolean;
  tier?: AutoPilotTier;
  routingSource?: string;
  primaryProvider?: ManagedProviderId;
  primaryErrorCategory?: GatewayErrorCategory;
  timestamp: string;
}

export interface RateLimitDecision {
  allowed: boolean;
  remaining?: number;
  resetAt?: number;
}

export interface GatewayRateLimiter {
  consume: (key: string, limit: number, windowMs: number) => Promise<RateLimitDecision> | RateLimitDecision;
}
