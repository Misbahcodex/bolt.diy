/**
 * Public Supabase configuration safe for browser and isomorphic modules.
 *
 * SECURITY BOUNDARY:
 * This module must NEVER read, reference, or accept `SUPABASE_SERVICE_ROLE_KEY`.
 */
export interface SupabasePublicConfig {
  url: string;
  anonKey: string;
}

const PLACEHOLDER_URL_FRAGMENTS = ['your-project-ref.supabase.co', 'your_supabase_url'];
const PLACEHOLDER_KEY_FRAGMENTS = ['your_supabase_anon_key', 'your_supabase_service_role_key', 'your_', 'here'];

export class SupabaseConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SupabaseConfigError';
  }
}

/**
 * Normalizes and validates a Supabase project URL.
 * Throws a descriptive error without echoing credentials.
 */
export function validateSupabaseUrl(rawUrl: string | undefined, varName = 'VITE_SUPABASE_URL'): string {
  const value = rawUrl?.trim();

  if (!value) {
    throw new SupabaseConfigError(
      `Missing required Supabase configuration: ${varName}. Set ${varName} in your environment configuration.`,
    );
  }

  if (PLACEHOLDER_URL_FRAGMENTS.some((fragment) => value.toLowerCase().includes(fragment))) {
    throw new SupabaseConfigError(
      `Invalid Supabase configuration: ${varName} still contains a placeholder value.`,
    );
  }

  let parsed: URL;

  try {
    parsed = new URL(value);
  } catch {
    throw new SupabaseConfigError(`Invalid Supabase configuration: ${varName} must be a valid http(s) URL.`);
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new SupabaseConfigError(`Invalid Supabase configuration: ${varName} must use http or https protocol.`);
  }

  if (parsed.protocol === 'http:' && parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
    throw new SupabaseConfigError(
      `Invalid Supabase configuration: ${varName} must use https for non-local hosts.`,
    );
  }

  return parsed.origin;
}

/**
 * Validates that a Supabase API key is present and not a template placeholder.
 * Never logs or echoes the key value in error messages.
 */
export function validateSupabaseKey(rawKey: string | undefined, varName: string): string {
  const value = rawKey?.trim();

  if (!value) {
    throw new SupabaseConfigError(
      `Missing required Supabase configuration: ${varName}. Set ${varName} in your environment configuration.`,
    );
  }

  const lower = value.toLowerCase();

  if (
    value.length < 20 ||
    PLACEHOLDER_KEY_FRAGMENTS.some((fragment) => lower === fragment || lower.startsWith('your_'))
  ) {
    throw new SupabaseConfigError(
      `Invalid Supabase configuration: ${varName} is malformed or still contains a placeholder value.`,
    );
  }

  return value;
}

/**
 * Resolves public Supabase URL and anon/publishable key for browser usage.
 * Reads strictly `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`.
 */
export function getSupabasePublicConfig(envOverride?: {
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_ANON_KEY?: string;
}): SupabasePublicConfig {
  const metaEnv = (import.meta.env ?? {}) as Record<string, string | undefined>;
  const procEnv =
    typeof process !== 'undefined' && process.env ? (process.env as Record<string, string | undefined>) : {};

  const rawUrl = envOverride?.VITE_SUPABASE_URL ?? metaEnv.VITE_SUPABASE_URL ?? procEnv.VITE_SUPABASE_URL;
  const rawAnonKey =
    envOverride?.VITE_SUPABASE_ANON_KEY ?? metaEnv.VITE_SUPABASE_ANON_KEY ?? procEnv.VITE_SUPABASE_ANON_KEY;

  return {
    url: validateSupabaseUrl(rawUrl, 'VITE_SUPABASE_URL'),
    anonKey: validateSupabaseKey(rawAnonKey, 'VITE_SUPABASE_ANON_KEY'),
  };
}

/**
 * Non-throwing check indicating whether valid public Supabase credentials exist.
 */
export function isSupabasePublicConfigured(envOverride?: {
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_ANON_KEY?: string;
}): boolean {
  try {
    getSupabasePublicConfig(envOverride);
    return true;
  } catch {
    return false;
  }
}
