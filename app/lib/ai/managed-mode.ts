/**
 * Client-side presentation flag for ORIX Studio Managed AI mode.
 * Defaults to `true` so end users do not select models, providers, or enter API keys.
 * Server routes independently enforce managed routing regardless of client state.
 */
export function isManagedAiUiEnabled(): boolean {
  return import.meta.env?.VITE_ORIX_AI_MODE !== 'byok';
}

export const ORIX_MANAGED_PROVIDER_LABEL = 'ORIX AI';
