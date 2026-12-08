import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseServiceRoleConfig } from './env';

/**
 * Creates a privileged server-only Supabase client authenticated with
 * `SUPABASE_SERVICE_ROLE_KEY`.
 *
 * CRITICAL AUTHORIZATION BOUNDARY:
 * - Bypasses PostgreSQL Row Level Security (RLS) completely.
 * - MUST ONLY reside inside `.server/` and NEVER be imported by browser code.
 * - MUST NEVER be used for user-facing queries where RLS should enforce tenant
 *   isolation; reserve strictly for trusted backend-only operations such as
 *   S1-03 atomic credit stored procedures and system audit writes AFTER
 *   verifying caller identity via `getAuthUser()` / `requireApiAuth()`.
 * - Session persistence and auto-refresh are disabled because service-role
 *   clients must never read or emit user browser cookies.
 */
export function createServiceRoleSupabaseClient(context?: unknown): SupabaseClient {
  const { url, serviceRoleKey } = getSupabaseServiceRoleConfig(context);

  return createClient(url, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}
