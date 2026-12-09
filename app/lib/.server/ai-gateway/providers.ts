import { createAnthropic } from '@ai-sdk/anthropic';
import { createDeepSeek } from '@ai-sdk/deepseek';
import { createOpenAI } from '@ai-sdk/openai';
import type { LanguageModel } from 'ai';
import type {
  AutoPilotTier,
  GatewayProviderDefinition,
  GatewayRoutePolicyId,
  ManagedProviderAdapter,
  ManagedProviderId,
  ResolvedGatewayTarget,
} from './types';
import { ApiError } from '~/lib/.server/api/errors';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('ai-gateway.providers');

const RETIRED_DEEPSEEK_MODELS = new Set(['deepseek-chat', 'deepseek-reasoner']);

export type DeepSeekThinkingMode = 'disabled' | 'enabled';

export const GATEWAY_PROVIDER_DEFINITIONS: Record<ManagedProviderId, GatewayProviderDefinition> = {
  deepseek: {
    id: 'deepseek',
    displayName: 'DeepSeek Flash',
    defaultModel: 'deepseek-flash',
    defaultBaseUrl: 'https://api.deepseek.com',
    envKeyName: 'DEEPSEEK_API_KEY',
    envModelName: 'DEEPSEEK_MODEL',
    envBaseUrlName: 'DEEPSEEK_BASE_URL',

    /*
     * DeepSeek V4 Flash: 1M context; up to 384K output (8K non-thinking / 64K thinking default), capped at 16,384 for cost/latency.
     * Source: https://api-docs.deepseek.com/api/create-chat-completion/
     */
    maxContextTokens: 1_000_000,
    maxOutputTokens: 16_384,
  },
  qwen: {
    id: 'qwen',
    displayName: 'Qwen Turbo',
    defaultModel: 'qwen-turbo',
    defaultBaseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    envKeyName: 'QWEN_API_KEY',
    envModelName: 'QWEN_MODEL',
    envBaseUrlName: 'QWEN_BASE_URL',

    /*
     * Alibaba Cloud Model Studio Qwen Turbo: 1M context; kept at 8,192 output pending higher official Alibaba doc limit.
     * Source: https://www.alibabacloud.com/help/en/model-studio/newly-released-models
     */
    maxContextTokens: 1_000_000,
    maxOutputTokens: 8_192,
  },
  anthropic: {
    id: 'anthropic',
    displayName: 'Anthropic Claude',
    defaultModel: 'claude-3-5-sonnet-20241022',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    envKeyName: 'ANTHROPIC_API_KEY',
    envModelName: 'ANTHROPIC_MODEL',

    /*
     * Claude 3.5 Sonnet (Oct 2024 snapshot): 200K context, 8,192 native max output.
     * Deprecated Aug 13, 2025 and retired Oct 28, 2025. Disabled as a default until updated.
     * Source: https://platform.claude.com/docs/en/release-notes/overview
     */
    disabled: true,
    maxContextTokens: 200_000,
    maxOutputTokens: 8_192,
  },
  moonshot: {
    id: 'moonshot',
    displayName: 'Moonshot Kimi',
    defaultModel: 'kimi-latest',
    defaultBaseUrl: 'https://api.moonshot.ai/v1',
    envKeyName: 'MOONSHOT_API_KEY',
    envModelName: 'MOONSHOT_MODEL',

    /*
     * Moonshot Kimi Latest (legacy 128K alias): deprecated on platform.kimi.ai in favor of kimi-k3*.
     * Kept at 8,192 output and disabled as a default until migrated.
     * Source: https://platform.kimi.ai/docs/models
     */
    disabled: true,
    maxContextTokens: 128_000,
    maxOutputTokens: 8_192,
  },
  zai: {
    id: 'zai',
    displayName: 'Z.ai GLM',
    defaultModel: 'glm-4.6',
    defaultBaseUrl: 'https://api.z.ai/api/coding/paas/v4',
    envKeyName: 'ZAI_API_KEY',
    envModelName: 'ZAI_MODEL',
    envBaseUrlName: 'ZAI_BASE_URL',

    /*
     * Z.ai GLM-4.6: 200K context, up to 128K output, capped at 16,384 for cost/latency.
     * Source: https://docs.z.ai/guides/llm/glm-4.6
     */
    maxContextTokens: 200_000,
    maxOutputTokens: 16_384,
  },
};

export const ROUTE_POLICY_PRIORITY: Record<GatewayRoutePolicyId, ManagedProviderId[]> = {
  mvp_default: ['deepseek'],
  tier_1: ['deepseek', 'qwen', 'zai', 'moonshot'],
  tier_2: ['deepseek', 'zai', 'qwen', 'moonshot'],
  tier_3: ['deepseek', 'zai', 'moonshot', 'qwen', 'anthropic'],
};

const managedAdapterRegistry = new Map<ManagedProviderId, ManagedProviderAdapter>();

export function registerManagedAdapter(adapter: ManagedProviderAdapter): void {
  managedAdapterRegistry.set(adapter.id, adapter);
}

registerManagedAdapter({
  id: 'deepseek',
  createModel(target: ResolvedGatewayTarget): LanguageModel {
    const deepseek = createDeepSeek({
      apiKey: target.apiKey,
      baseURL: target.baseUrl,
    });

    return deepseek.chat(target.modelId);
  },
});

registerManagedAdapter({
  id: 'qwen',
  createModel(target: ResolvedGatewayTarget): LanguageModel {
    /*
     * @ai-sdk/openai .chat() natively uses OpenAI-compatible /chat/completions
     * and sets `stream_options: { include_usage: true }` during streaming, matching
     * Alibaba Cloud Model Studio / DashScope OpenAI-compatible mode.
     */
    const qwen = createOpenAI({
      name: 'qwen',
      apiKey: target.apiKey,
      baseURL: target.baseUrl,
    });

    return qwen.chat(target.modelId);
  },
});

registerManagedAdapter({
  id: 'zai',
  createModel(target: ResolvedGatewayTarget): LanguageModel {
    const zai = createOpenAI({
      name: 'zai',
      apiKey: target.apiKey,
      baseURL: target.baseUrl,
    });

    return zai.chat(target.modelId);
  },
});

registerManagedAdapter({
  id: 'moonshot',
  createModel(target: ResolvedGatewayTarget): LanguageModel {
    const moonshot = createOpenAI({
      name: 'moonshot',
      apiKey: target.apiKey,
      baseURL: target.baseUrl,
    });

    return moonshot.chat(target.modelId);
  },
});

registerManagedAdapter({
  id: 'anthropic',
  createModel(target: ResolvedGatewayTarget): LanguageModel {
    const anthropic = createAnthropic({
      apiKey: target.apiKey,
      ...(target.baseUrl ? { baseURL: target.baseUrl } : {}),
    });

    return anthropic(target.modelId);
  },
});

export function getManagedAdapter(providerId: ManagedProviderId): ManagedProviderAdapter {
  const adapter = managedAdapterRegistry.get(providerId);

  if (!adapter) {
    throw new ApiError('ORIX AI provider adapter is not available.', {
      status: 503,
      code: 'provider_not_registered',
      isRetryable: false,
      provider: 'ORIX AI',
    });
  }

  return adapter;
}

export function readServerEnvVar(name: string, serverEnv?: unknown): string | undefined {
  const cloudflareEnv = serverEnv as Record<string, unknown> | undefined;

  const fromWorker =
    cloudflareEnv && typeof cloudflareEnv[name] === 'string' ? (cloudflareEnv[name] as string) : undefined;

  const fromProcess = typeof process !== 'undefined' && process.env ? process.env[name] : undefined;
  const candidate = (fromWorker ?? fromProcess)?.trim();

  if (!candidate || candidate.length === 0) {
    return undefined;
  }

  if (/^your_.*_here$/i.test(candidate) || candidate.includes('placeholder')) {
    return undefined;
  }

  return candidate;
}

/**
 * Managed mode is enforced by default for ORIX Studio so client cookies/payloads cannot
 * alter the model, provider, or API key. Legacy BYOK can only be enabled by explicit
 * server configuration (`ORIX_AI_MODE=byok`).
 */
export function isManagedAiMode(serverEnv?: unknown): boolean {
  const configuredMode = readServerEnvVar('ORIX_AI_MODE', serverEnv)?.toLowerCase();
  return configuredMode !== 'byok';
}

function parseTierFromPolicyId(policyId: GatewayRoutePolicyId): AutoPilotTier | undefined {
  if (policyId === 'tier_1') {
    return 1;
  }

  if (policyId === 'tier_2') {
    return 2;
  }

  if (policyId === 'tier_3') {
    return 3;
  }

  return undefined;
}

interface TierSpecEntry {
  providerId: ManagedProviderId;
  modelOverride?: string;
}

function parseTierModelSpecs(serverEnv: unknown, tier: AutoPilotTier): TierSpecEntry[] | null {
  const raw = readServerEnvVar(`ORIX_TIER_${tier}_MODELS`, serverEnv);

  if (!raw) {
    return null;
  }

  const parsed: TierSpecEntry[] = [];
  const seen = new Set<ManagedProviderId>();

  for (const token of raw.split(',')) {
    const trimmed = token.trim();

    if (!trimmed) {
      continue;
    }

    const colonIdx = trimmed.indexOf(':');
    const providerRaw = (colonIdx === -1 ? trimmed : trimmed.slice(0, colonIdx)).trim().toLowerCase();
    const modelOverride = colonIdx === -1 ? undefined : trimmed.slice(colonIdx + 1).trim() || undefined;

    if (
      providerRaw in GATEWAY_PROVIDER_DEFINITIONS &&
      managedAdapterRegistry.has(providerRaw as ManagedProviderId) &&
      !seen.has(providerRaw as ManagedProviderId)
    ) {
      const providerId = providerRaw as ManagedProviderId;
      seen.add(providerId);
      parsed.push({ providerId, modelOverride });
    }
  }

  return parsed.length > 0 ? parsed : null;
}

export function resolveProviderOrder(
  serverEnv?: unknown,
  policyId: GatewayRoutePolicyId = 'mvp_default',
): ManagedProviderId[] {
  const tier = parseTierFromPolicyId(policyId);

  if (tier) {
    const specEntries = parseTierModelSpecs(serverEnv, tier);

    if (specEntries) {
      return specEntries.map((entry) => entry.providerId);
    }

    const tierOrder = readServerEnvVar(`ORIX_TIER_${tier}_PROVIDER_ORDER`, serverEnv);

    if (tierOrder) {
      const parsed = tierOrder
        .split(',')
        .map((item) => item.trim().toLowerCase())
        .filter(
          (item): item is ManagedProviderId =>
            item in GATEWAY_PROVIDER_DEFINITIONS && managedAdapterRegistry.has(item as ManagedProviderId),
        );

      if (parsed.length > 0) {
        return Array.from(new Set(parsed));
      }
    }
  }

  const overrideOrder = readServerEnvVar('ORIX_AI_PROVIDER_ORDER', serverEnv);

  if (overrideOrder) {
    const parsed = overrideOrder
      .split(',')
      .map((item) => item.trim().toLowerCase())
      .filter(
        (item): item is ManagedProviderId =>
          item in GATEWAY_PROVIDER_DEFINITIONS && managedAdapterRegistry.has(item as ManagedProviderId),
      );

    if (parsed.length > 0) {
      return Array.from(new Set(parsed));
    }
  }

  return [...ROUTE_POLICY_PRIORITY[policyId]];
}

/**
 * DeepSeek V4 models (`deepseek-flash`) enable thinking by default in `@ai-sdk/deepseek`
 * unless explicitly disabled. Default to non-thinking (`disabled`) until multi-turn tool
 * calls with `reasoning_content` are validated against staging credentials.
 */
export function resolveDeepSeekThinkingType(serverEnv?: unknown, tier?: AutoPilotTier): DeepSeekThinkingMode {
  if (tier === 3) {
    const tier3Thinking = readServerEnvVar('ORIX_TIER_3_DEEPSEEK_THINKING', serverEnv)?.toLowerCase();

    if (tier3Thinking === 'enabled') {
      return 'enabled';
    }

    if (tier3Thinking === 'disabled') {
      return 'disabled';
    }
  }

  const configured = readServerEnvVar('ORIX_DEEPSEEK_THINKING', serverEnv)?.toLowerCase();

  return configured === 'enabled' ? 'enabled' : 'disabled';
}

export function getGatewayProviderOptions(
  target: Pick<ResolvedGatewayTarget, 'providerId'>,
  serverEnv?: unknown,
  tier?: AutoPilotTier,
) {
  if (target.providerId === 'deepseek') {
    return {
      deepseek: {
        thinking: { type: resolveDeepSeekThinkingType(serverEnv, tier) },
      },
    };
  }

  return undefined;
}

function isCompatibleQwenBaseUrl(baseUrl: string | undefined): boolean {
  if (!baseUrl) {
    return false;
  }

  try {
    const parsed = new URL(baseUrl);

    if (parsed.protocol !== 'https:') {
      return false;
    }

    const host = parsed.hostname.toLowerCase();

    // Reject China Mainland DashScope hosts that cannot accept International/Singapore keys.
    if (host === 'dashscope.aliyuncs.com' || host.endsWith('.dashscope.aliyuncs.com')) {
      return false;
    }

    if (/\.cn-[a-z0-9-]+\.maas\.aliyuncs\.com$/i.test(host)) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
}

export function resolveGatewayTargets(
  serverEnv?: unknown,
  policyId: GatewayRoutePolicyId = 'mvp_default',
): ResolvedGatewayTarget[] {
  const tier = parseTierFromPolicyId(policyId);
  const specEntries = tier ? parseTierModelSpecs(serverEnv, tier) : null;

  const specMap = new Map<ManagedProviderId, string | undefined>(
    (specEntries ?? []).map((entry) => [entry.providerId, entry.modelOverride]),
  );

  const order = resolveProviderOrder(serverEnv, policyId);
  const targets: ResolvedGatewayTarget[] = [];

  for (const providerId of order) {
    if (!managedAdapterRegistry.has(providerId)) {
      continue;
    }

    const def = GATEWAY_PROVIDER_DEFINITIONS[providerId];
    const apiKey = readServerEnvVar(def.envKeyName, serverEnv);

    if (!apiKey) {
      continue;
    }

    const tierModelVar = tier
      ? readServerEnvVar(`ORIX_TIER_${tier}_${providerId.toUpperCase()}_MODEL`, serverEnv)
      : undefined;

    const configuredModel = tierModelVar ?? specMap.get(providerId) ?? readServerEnvVar(def.envModelName, serverEnv);

    if (def.disabled && !configuredModel) {
      logger.warn(
        `Skipping disabled/retired default model "${def.defaultModel}" for provider "${providerId}" without an explicit active model override.`,
      );
      continue;
    }

    let modelId = configuredModel ?? def.defaultModel;

    if (providerId === 'deepseek' && configuredModel && RETIRED_DEEPSEEK_MODELS.has(configuredModel.toLowerCase())) {
      logger.warn(`Ignoring retired DeepSeek model alias "${configuredModel}"; using "${def.defaultModel}".`);
      modelId = def.defaultModel;
    }

    const baseUrlRaw = def.envBaseUrlName ? readServerEnvVar(def.envBaseUrlName, serverEnv) : undefined;
    const baseUrl = (baseUrlRaw ?? def.defaultBaseUrl)?.replace(/\/+$/, '');

    if (providerId === 'qwen' && !isCompatibleQwenBaseUrl(baseUrl)) {
      logger.warn('Ignoring Qwen target with incompatible or non-HTTPS regional endpoint configuration.');
      continue;
    }

    targets.push({
      providerId,
      modelId,
      baseUrl,
      apiKey,
      maxContextTokens: def.maxContextTokens,
      maxOutputTokens: def.maxOutputTokens,
    });
  }

  return targets;
}

export function validateGatewayConfiguration(serverEnv?: unknown): {
  valid: boolean;
  configuredProviders: ManagedProviderId[];
} {
  const targets = resolveGatewayTargets(serverEnv);
  return {
    valid: targets.length > 0,
    configuredProviders: targets.map((t) => t.providerId),
  };
}
