import type { LoaderFunctionArgs } from 'react-router';
import { isManagedAiMode, PUBLIC_GATEWAY_PROVIDER_LABEL } from '~/lib/.server/ai-gateway';
import { validateByokProviderSettingsBaseUrls } from '~/lib/.server/api/proxy-helpers';
import { withAuthenticatedApi } from '~/lib/.server/auth/guard';
import { getApiKeysFromCookie, getProviderSettingsFromCookie } from '~/lib/api/cookies';
import { LLMManager } from '~/lib/modules/llm/manager';
import type { ModelInfo } from '~/lib/modules/llm/types';
import type { ProviderInfo } from '~/types/model';

let cachedProviders: ProviderInfo[] | null = null;
let cachedDefaultProvider: ProviderInfo | null = null;

function getProviderInfo(llmManager: LLMManager) {
  if (!cachedProviders) {
    cachedProviders = llmManager.getAllProviders().map((provider) => ({
      name: provider.name,
      staticModels: provider.staticModels,
      getApiKeyLink: provider.getApiKeyLink,
      labelForGetApiKey: provider.labelForGetApiKey,
      icon: provider.icon,
    }));
  }

  if (!cachedDefaultProvider) {
    const defaultProvider = llmManager.getDefaultProvider();
    cachedDefaultProvider = {
      name: defaultProvider.name,
      staticModels: defaultProvider.staticModels,
      getApiKeyLink: defaultProvider.getApiKeyLink,
      labelForGetApiKey: defaultProvider.labelForGetApiKey,
      icon: defaultProvider.icon,
    };
  }

  return { providers: cachedProviders, defaultProvider: cachedDefaultProvider };
}

async function modelsLoader({ request, params, context }: LoaderFunctionArgs): Promise<Response> {
  const cloudflareEnv = (context as unknown as { cloudflare?: { env?: Record<string, string> } })?.cloudflare?.env;

  /*
   * In ORIX managed-provider mode, hide internal model/provider routing and avoid
   * probing external dynamic `/models` APIs with server keys.
   */
  if (isManagedAiMode(cloudflareEnv)) {
    return Response.json({
      managed: true,
      modelList: [],
      providers: [],
      defaultProvider: {
        name: PUBLIC_GATEWAY_PROVIDER_LABEL,
        staticModels: [],
      },
    });
  }

  const llmManager = LLMManager.getInstance(cloudflareEnv);

  // Get client side maintained API keys and provider settings from cookies
  const cookieHeader = request.headers.get('Cookie');
  const apiKeys = getApiKeysFromCookie(cookieHeader);
  const providerSettings = getProviderSettingsFromCookie(cookieHeader);

  try {
    validateByokProviderSettingsBaseUrls(providerSettings);
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : 'Invalid provider baseUrl' },
      { status: 400 },
    );
  }

  const enabledProviderNames = new URL(request.url).searchParams.get('providers')?.split(',').filter(Boolean);

  const { providers, defaultProvider } = getProviderInfo(llmManager);

  let modelList: ModelInfo[] = [];

  if (params.provider) {
    // Only update models for the specific provider
    const provider = llmManager.getProvider(params.provider);

    if (provider) {
      modelList = await llmManager.getModelListFromProvider(provider, {
        apiKeys,
        providerSettings,
        serverEnv: cloudflareEnv,
      });
    }
  } else {
    // Update all models
    modelList = await llmManager.updateModelList({
      apiKeys,
      providerSettings,
      serverEnv: cloudflareEnv,
      enabledProviderNames,
    });
  }

  return Response.json({
    modelList,
    providers,
    defaultProvider,
  });
}

export const loader = withAuthenticatedApi(modelsLoader, {
  allowedMethods: ['GET'],
  rateLimit: false,
});
