import { createBrowserClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabasePublicConfig } from './env';

let browserClientSingleton: SupabaseClient | null = null;
let cachedConfigSignature: string | null = null;

/**
 * Returns the singleton browser Supabase client powered by `@supabase/ssr`.
 *
 * SECURITY BOUNDARY:
 * - Browser-only module (`.client.ts` convention).
 * - Uses strictly `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`.
 * - Never accesses or bundles `SUPABASE_SERVICE_ROLE_KEY`.
 * - Reuses a single instance to avoid duplicate auth listeners and refresh races.
 */
export function getBrowserSupabaseClient(envOverride?: {
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_ANON_KEY?: string;
}): SupabaseClient {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    throw new Error(
      'getBrowserSupabaseClient() can only be called in a browser environment. Use createServerSupabaseClient() on the server.',
    );
  }

  const { url, anonKey } = getSupabasePublicConfig(envOverride);
  const signature = `${url}|${anonKey}`;

  if (browserClientSingleton && cachedConfigSignature === signature) {
    return browserClientSingleton;
  }

  browserClientSingleton = createBrowserClient(url, anonKey, {
    isSingleton: !envOverride,
  });
  cachedConfigSignature = signature;

  return browserClientSingleton;
}

/**
 * Resets the module-level browser client cache. Intended strictly for tests.
 */
export function resetBrowserSupabaseClientForTests(): void {
  browserClientSingleton = null;
  cachedConfigSignature = null;
}
