import type { AuthError, SupabaseClient, User } from '@supabase/supabase-js';
import { redirect } from 'react-router';
import { clearSupabaseAuthCookies } from '~/lib/.server/supabase/cookies';
import { isSupabaseServerConfigured } from '~/lib/.server/supabase/env';
import { createServerSupabaseClient } from '~/lib/.server/supabase/server';
import { toPublicAuthUser, type PublicAuthUser } from '~/lib/auth/types';

export interface AuthResolution {
  user: User | null;
  publicUser: PublicAuthUser | null;
  headers: Headers;
  supabase: SupabaseClient;
  error: AuthError | null;
}

export interface OptionalAuthResolution {
  user: User | null;
  publicUser: PublicAuthUser | null;
  headers: Headers;
  supabase: SupabaseClient | null;
  configured: boolean;
}

export interface AuthenticatedContext {
  user: User;
  publicUser: PublicAuthUser;
  headers: Headers;
  supabase: SupabaseClient;
}

/**
 * Extracts an explicit `Bearer <jwt>` token from the `Authorization` header if present.
 */
export function extractBearerToken(request: Request): string | null {
  const authHeader = request.headers.get('Authorization');

  if (!authHeader) {
    return null;
  }

  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  return match?.[1]?.trim() || null;
}

/**
 * Prevents open redirects by allowing only internal relative paths (starting with `/`
 * and not `//`, `/\`, backslashes, or control characters).
 */
export function sanitizeRedirectPath(target: string | null | undefined, fallback = '/'): string {
  if (!target || typeof target !== 'string') {
    return fallback;
  }

  const trimmed = target.trim();

  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.startsWith('/\\') ||
    trimmed.includes('\\') ||
    /[\u0000-\u001F\u007F]/.test(trimmed)
  ) {
    return fallback;
  }

  try {
    const parsed = new URL(trimmed, 'https://orix.internal');

    if (parsed.origin !== 'https://orix.internal' || !parsed.pathname.startsWith('/')) {
      return fallback;
    }

    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}

/**
 * Sanitizes post-login/signup/callback redirect destinations and blocks auth
 * route redirect loops (`/`, `/auth/login`, `/auth/signup`, `/auth/callback`, `/auth/logout`).
 */
export function sanitizeAuthDestination(
  target: string | null | undefined,
  fallback = '/studio',
  options?: { allowPaths?: readonly string[] },
): string {
  const safePath = sanitizeRedirectPath(target, fallback);
  const pathname = safePath.split('?')[0]?.split('#')[0] ?? '';

  if (options?.allowPaths?.includes(pathname)) {
    return safePath;
  }

  if (safePath === '/' || safePath === '/auth' || safePath.startsWith('/auth/')) {
    return fallback;
  }

  return safePath;
}

function isPermanentAuthFailure(error: AuthError | null): boolean {
  if (!error) {
    return false;
  }

  const status = typeof error.status === 'number' ? error.status : 0;
  return status >= 400 && status < 500;
}

/**
 * Resolves the verified Supabase user for the incoming request.
 *
 * SECURITY GUARANTEES:
 * - Uses `supabase.auth.getUser()` for server-verified identity; NEVER trusts
 *   unverified `getSession()` cookie claims for authorization.
 * - Uses a fresh per-request server client and isolated cookie jar.
 * - Captures refreshed `Set-Cookie` headers when access tokens rotate.
 * - Never trusts user IDs passed via headers, query params, or request bodies.
 */
export interface AuthResolutionOptions {
  /**
   * Controls where the ORIX session credential may be read from:
   * - `'cookie-or-bearer'` (default): check `Authorization: Bearer <jwt>` first, then session cookies.
   * - `'cookie'`: verify only the browser session cookie; ignore `Authorization` headers
   *   intended for downstream third-party APIs (e.g., Supabase Management API PATs, Vercel/GitHub tokens).
   */
  authSource?: 'cookie' | 'cookie-or-bearer';
}

export async function getAuthUser(
  request: Request,
  context?: unknown,
  options: AuthResolutionOptions = {},
): Promise<AuthResolution> {
  const { supabase, headers, cookieAdapter } = createServerSupabaseClient(request, context);
  const bearerToken = options.authSource === 'cookie' ? null : extractBearerToken(request);

  const { data, error } = bearerToken
    ? await supabase.auth.getUser(bearerToken)
    : await supabase.auth.getUser();

  const user = error ? null : (data?.user ?? null);

  if (!user && !bearerToken && isPermanentAuthFailure(error)) {
    clearSupabaseAuthCookies(request, cookieAdapter);
  }

  return {
    user,
    publicUser: toPublicAuthUser(user),
    headers,
    supabase,
    error: error ?? null,
  };
}

/**
 * Resolves the authenticated user if Supabase SSR environment variables are
 * configured; otherwise returns an unauthenticated empty context cleanly so
 * baseline bolt.diy public routes continue operating when unconfigured.
 */
export async function getOptionalAuthUser(request: Request, context?: unknown): Promise<OptionalAuthResolution> {
  if (!isSupabaseServerConfigured(context)) {
    return {
      user: null,
      publicUser: null,
      headers: new Headers(),
      supabase: null,
      configured: false,
    };
  }

  const { user, publicUser, headers, supabase } = await getAuthUser(request, context);

  return {
    user,
    publicUser,
    headers,
    supabase,
    configured: true,
  };
}

/**
 * Enforces authentication for server-rendered React Router loaders/actions.
 * Redirects unauthenticated visitors safely to `loginPath` with a validated
 * internal `redirectTo` parameter.
 */
export async function requireAuthUser(
  request: Request,
  context?: unknown,
  options: { loginPath?: string; includeRedirectTo?: boolean } = {},
): Promise<AuthenticatedContext> {
  let resolution: AuthResolution;

  try {
    resolution = await getAuthUser(request, context);
  } catch (error) {
    if (error instanceof Error && error.name === 'SupabaseConfigError') {
      throw new Response('Authentication service is not configured.', {
        status: 503,
        headers: { 'Cache-Control': 'no-store' },
      });
    }

    throw error;
  }

  const { user, publicUser, headers, supabase } = resolution;

  if (!user || !publicUser) {
    const loginPath = sanitizeRedirectPath(options.loginPath, '/auth/login');
    const url = new URL(request.url);
    const currentRelative = sanitizeRedirectPath(`${url.pathname}${url.search}`, '/studio');

    const redirectTarget =
      options.includeRedirectTo !== false && currentRelative !== loginPath
        ? `${loginPath}?redirectTo=${encodeURIComponent(currentRelative)}`
        : loginPath;

    headers.set('Cache-Control', 'no-store');
    throw redirect(redirectTarget, { headers });
  }

  return {
    user,
    publicUser,
    headers,
    supabase,
  };
}

/**
 * Enforces authentication for protected API routes.
 * Throws a 401 Unauthorized JSON Response (preserving any cookie cleanup headers)
 * if the caller cannot be cryptographically verified via `supabase.auth.getUser()`.
 */
export async function requireApiAuth(
  request: Request,
  context?: unknown,
  options: AuthResolutionOptions = {},
): Promise<AuthenticatedContext> {
  const { user, publicUser, headers, supabase } = await getAuthUser(request, context, options);

  if (!user || !publicUser) {
    headers.set('Cache-Control', 'no-store');

    throw Response.json(
      {
        error: 'Unauthorized: Valid authentication is required.',
        code: 'AUTH_REQUIRED',
      },
      {
        status: 401,
        headers,
      },
    );
  }

  return {
    user,
    publicUser,
    headers,
    supabase,
  };
}

/**
 * Terminates the active Supabase session and clears all Supabase auth cookies
 * from the outgoing response headers.
 */
export async function signOutUser(request: Request, context?: unknown): Promise<{ headers: Headers }> {
  const { supabase, headers, cookieAdapter } = createServerSupabaseClient(request, context);

  try {
    await supabase.auth.signOut();
  } catch {
    // Always clear cookies locally even if upstream session revocation fails.
  }

  clearSupabaseAuthCookies(request, cookieAdapter);
  headers.set('Cache-Control', 'private, no-cache, no-store, must-revalidate');

  return { headers };
}
