import type { LoaderFunctionArgs } from 'react-router';
import { isManagedAiMode } from '~/lib/.server/ai-gateway';
import { withAuthenticatedApi } from '~/lib/.server/auth/guard';
import { getApiKeysFromCookie } from '~/lib/api/cookies';
import { LLMManager } from '~/lib/modules/llm/manager';

async function checkEnvKeyLoader({ context, request }: LoaderFunctionArgs) {
  const cloudflareEnv = (context as unknown as { cloudflare?: { env?: Record<string, string> } })?.cloudflare?.env;

  if (isManagedAiMode(cloudflareEnv)) {
    return Response.json({ isSet: false, managed: true });
  }
  const url = new URL(request.url);
  const provider = url.searchParams.get('provider');

  if (!provider) {
    return Response.json({ isSet: false });
  }

  const llmManager = LLMManager.getInstance(context?.cloudflare?.env as any);
  const providerInstance = llmManager.getProvider(provider);

  if (!providerInstance || !providerInstance.config.apiTokenKey) {
    return Response.json({ isSet: false });
  }

  const envVarName = providerInstance.config.apiTokenKey;

  // Get API keys from cookie
  const cookieHeader = request.headers.get('Cookie');
  const apiKeys = getApiKeysFromCookie(cookieHeader);

  /*
   * Check API key in order of precedence:
   * 1. Client-side API keys (from cookies)
   * 2. Server environment variables (from Cloudflare env)
   * 3. Process environment variables (from .env.local)
   * 4. LLMManager environment variables
   */
  const isSet = !!(
    apiKeys?.[provider] ||
    (context?.cloudflare?.env as Record<string, any>)?.[envVarName] ||
    process.env[envVarName] ||
    llmManager.env[envVarName]
  );

  return Response.json({ isSet });
}

export const loader = withAuthenticatedApi(checkEnvKeyLoader, {
  allowedMethods: ['GET'],
  rateLimit: false,
});
