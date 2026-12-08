import { SupabaseConfigError, validateSupabaseKey, validateSupabaseUrl } from '~/lib/auth/env';

export interface SupabaseServerEnvBindings {
  SUPABASE_URL?: string;
  SUPABASE_ANON_KEY?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_ANON_KEY?: string;
}

export interface SupabaseServerConfig {
  url: string;
  anonKey: string;
}

export interface SupabaseServiceRoleConfig {
  url: string;
  serviceRoleKey: string;
}

/**
 * Extracts Cloudflare Worker or Node environment bindings from React Router context.
 */
function readEnvRecord(context?: unknown): Record<string, string | undefined> {
  const cfEnv = (context as { cloudflare?: { env?: Record<string, unknown> } } | undefined)?.cloudflare?.env;
  const procEnv =
    typeof process !== 'undefined' && process.env ? (process.env as Record<string, string | undefined>) : {};
  const metaEnv = (import.meta.env ?? {}) as Record<string, string | undefined>;

  const result: Record<string, string | undefined> = {};
  const keys: Array<keyof SupabaseServerEnvBindings> = [
    'SUPABASE_URL',
    'SUPABASE_ANON_KEY',
    'SUPABASE_SERVICE_ROLE_KEY',
    'VITE_SUPABASE_URL',
    'VITE_SUPABASE_ANON_KEY',
  ];

  for (const key of keys) {
    const cfVal = cfEnv && typeof cfEnv[key] === 'string' ? (cfEnv[key] as string) : undefined;
    const procVal = procEnv[key];

    /*
     * Never read `SUPABASE_SERVICE_ROLE_KEY` from `import.meta.env` to ensure
     * Vite's client-facing env replacement cannot interact with privileged keys.
     */
    const metaVal = key === 'SUPABASE_SERVICE_ROLE_KEY' ? undefined : metaEnv[key];

    result[key] =
      [cfVal, procVal, metaVal].find((v) => typeof v === 'string' && v.trim().length > 0)?.trim() ?? undefined;
  }

  return result;
}

function assertServerOnlyRuntime(caller: string): void {
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    throw new SupabaseConfigError(
      `Security violation: ${caller} is restricted to server-side execution and cannot run in a browser.`,
    );
  }
}

/**
 * Resolves and validates public/anon Supabase credentials for SSR requests.
 * Checks `SUPABASE_URL` / `SUPABASE_ANON_KEY` first, with fallback to `VITE_*` equivalents.
 */
export function getSupabaseServerConfig(context?: unknown): SupabaseServerConfig {
  assertServerOnlyRuntime('getSupabaseServerConfig()');

  const env = readEnvRecord(context);
  const rawUrl = env.SUPABASE_URL ?? env.VITE_SUPABASE_URL;
  const rawAnonKey = env.SUPABASE_ANON_KEY ?? env.VITE_SUPABASE_ANON_KEY;

  return {
    url: validateSupabaseUrl(rawUrl, env.SUPABASE_URL ? 'SUPABASE_URL' : 'SUPABASE_URL / VITE_SUPABASE_URL'),
    anonKey: validateSupabaseKey(
      rawAnonKey,
      env.SUPABASE_ANON_KEY ? 'SUPABASE_ANON_KEY' : 'SUPABASE_ANON_KEY / VITE_SUPABASE_ANON_KEY',
    ),
  };
}

/**
 * Non-throwing check to verify if SSR Supabase credentials are configured.
 */
export function isSupabaseServerConfigured(context?: unknown): boolean {
  try {
    getSupabaseServerConfig(context);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves and validates server-only privileged service-role credentials.
 *
 * SECURITY BOUNDARY:
 * - Strictly requires `SUPABASE_SERVICE_ROLE_KEY` (never reads `VITE_` vars).
 * - Never returns or logs the key in error messages.
 */
export function getSupabaseServiceRoleConfig(context?: unknown): SupabaseServiceRoleConfig {
  assertServerOnlyRuntime('getSupabaseServiceRoleConfig()');

  const env = readEnvRecord(context);
  const rawUrl = env.SUPABASE_URL ?? env.VITE_SUPABASE_URL;

  return {
    url: validateSupabaseUrl(rawUrl, 'SUPABASE_URL'),
    serviceRoleKey: validateSupabaseKey(env.SUPABASE_SERVICE_ROLE_KEY, 'SUPABASE_SERVICE_ROLE_KEY'),
  };
}

export function isSupabaseServiceRoleConfigured(context?: unknown): boolean {
  try {
    getSupabaseServiceRoleConfig(context);
    return true;
  } catch {
    return false;
  }
}
