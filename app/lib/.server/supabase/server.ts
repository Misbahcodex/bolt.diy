import { createServerClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createSupabaseCookieAdapter, type SupabaseCookieAdapter } from './cookies';
import { getSupabaseServerConfig } from './env';

export interface ServerSupabaseContext {
  supabase: SupabaseClient;
  headers: Headers;
  cookieAdapter: SupabaseCookieAdapter;
}

/**
 * Creates an isolated, per-request Supabase SSR client bound to the incoming
 * `Request` cookies and an outgoing response `Headers` instance.
 *
 * SECURITY BOUNDARY:
 * - Never cached as a global singleton; each HTTP request gets its own client
 *   and isolated cookie jar to prevent cross-user session leakage.
 * - Uses strictly the public/anon Supabase key so Row Level Security (RLS) is
 *   fully enforced for all queries executed by this client.
 */
export function createServerSupabaseClient(
  request: Request,
  context?: unknown,
  targetHeaders?: Headers,
): ServerSupabaseContext {
  const { url, anonKey } = getSupabaseServerConfig(context);
  const cookieAdapter = createSupabaseCookieAdapter(request, targetHeaders);

  const supabase = createServerClient(url, anonKey, {
    cookies: cookieAdapter.cookies,
  });

  return {
    supabase,
    headers: cookieAdapter.headers,
    cookieAdapter,
  };
}
