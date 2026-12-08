import { ApiError } from '~/lib/.server/api/errors';
import type { SandboxProvider, SandboxProviderId } from './types';
import { WebContainerCompatSandboxProvider } from './webcontainer-provider';

const providerRegistry = new Map<SandboxProviderId, SandboxProvider>();

// Default compatibility provider for browser WebContainer runtime
providerRegistry.set('webcontainer', new WebContainerCompatSandboxProvider());

function readEnvFlag(key: string, context?: unknown): string | undefined {
  const cfEnv = (context as { cloudflare?: { env?: Record<string, unknown> } } | undefined)?.cloudflare?.env;
  const cfVal = cfEnv && typeof cfEnv[key] === 'string' ? (cfEnv[key] as string) : undefined;
  const procVal = typeof process !== 'undefined' && process.env ? process.env[key] : undefined;
  return cfVal ?? procVal;
}

export function registerSandboxProvider(provider: SandboxProvider): void {
  providerRegistry.set(provider.providerId, provider);
}

export function getRegisteredSandboxProvider(providerId: SandboxProviderId): SandboxProvider | undefined {
  return providerRegistry.get(providerId);
}

export function getConfiguredSandboxProviderId(context?: unknown): SandboxProviderId {
  const raw = readEnvFlag('ORIX_SANDBOX_PROVIDER', context)?.trim().toLowerCase();
  if (raw === 'e2b' || raw === 'daytona' || raw === 'webcontainer') {
    return raw;
  }
  return 'webcontainer';
}

export function getSandboxProviderStatus(context?: unknown): {
  activeProvider: SandboxProviderId;
  remoteSandboxReady: boolean;
  pendingDecision: boolean;
  reason: string;
} {
  const activeProvider = getConfiguredSandboxProviderId(context);

  if (activeProvider === 'e2b') {
    const hasKey = Boolean(readEnvFlag('E2B_API_KEY', context)?.trim());
    const hasAdapter = providerRegistry.has('e2b');
    return {
      activeProvider,
      remoteSandboxReady: hasKey && hasAdapter,
      pendingDecision: !(hasKey && hasAdapter),
      reason:
        hasKey && hasAdapter
          ? 'E2B provider adapter active.'
          : 'BLOCKED: E2B adapter/API key (E2B_API_KEY) not configured.',
    };
  }

  if (activeProvider === 'daytona') {
    const hasKey = Boolean(readEnvFlag('DAYTONA_API_KEY', context)?.trim());
    const hasAdapter = providerRegistry.has('daytona');
    return {
      activeProvider,
      remoteSandboxReady: hasKey && hasAdapter,
      pendingDecision: !(hasKey && hasAdapter),
      reason:
        hasKey && hasAdapter
          ? 'Daytona provider adapter active.'
          : 'BLOCKED: Daytona adapter/API key (DAYTONA_API_KEY) not configured.',
    };
  }

  return {
    activeProvider: 'webcontainer',
    remoteSandboxReady: false,
    pendingDecision: true,
    reason:
      'Running browser WebContainer baseline; E2B vs Daytona remote sandbox provider decision & credentials pending.',
  };
}

export function resolveSandboxProvider(context?: unknown): SandboxProvider {
  const providerId = getConfiguredSandboxProviderId(context);
  const provider = providerRegistry.get(providerId);

  if (!provider) {
    throw new ApiError(
      `Remote sandbox provider "${providerId}" is not implemented or missing approved credentials.`,
      { status: 501, code: 'remote_sandbox_not_configured', isRetryable: false },
    );
  }

  return provider;
}
