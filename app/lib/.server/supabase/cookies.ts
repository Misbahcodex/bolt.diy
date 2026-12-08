import { parseCookieHeader, serializeCookieHeader, type CookieMethodsServer, type CookieOptions } from '@supabase/ssr';

const SUPABASE_AUTH_COOKIE_PATTERN = /^sb-.+-(auth-token|code-verifier)(\.\d+)?$/;

export function isHttpsRequest(request: Request): boolean {
  try {
    const url = new URL(request.url);

    if (url.protocol === 'https:') {
      return true;
    }
  } catch {
    // Fall through to header check
  }

  return request.headers.get('x-forwarded-proto')?.toLowerCase() === 'https';
}

/**
 * Extracts all individual `Set-Cookie` header strings from a `Headers` instance
 * without collapsing multiple cookies into a comma-joined string.
 */
export function readSetCookieHeaders(headers: Headers): string[] {
  const headersWithGetSetCookie = headers as Headers & { getSetCookie?: () => string[] };

  if (typeof headersWithGetSetCookie.getSetCookie === 'function') {
    return headersWithGetSetCookie.getSetCookie();
  }

  const single = headers.get('Set-Cookie');
  return single ? [single] : [];
}

/**
 * Safely copies all `Set-Cookie` and cache-prevention headers from `source`
 * onto `target`, preserving multiple `Set-Cookie` headers (such as chunked
 * Supabase session tokens).
 */
export function mergeAuthHeaders(target: Headers, source: Headers): Headers {
  const setCookies = readSetCookieHeaders(source);

  for (const cookieHeader of setCookies) {
    target.append('Set-Cookie', cookieHeader);
  }

  const cacheControl = source.get('Cache-Control');

  if (cacheControl && !target.has('Cache-Control')) {
    target.set('Cache-Control', cacheControl);
  }

  return target;
}

export interface SupabaseCookieAdapter {
  cookies: CookieMethodsServer;
  headers: Headers;
}

/**
 * Creates a per-request cookie adapter integrating Web Standard Request/Headers
 * (React Router / Cloudflare Workers) with `@supabase/ssr`.
 *
 * SECURITY & CORRECTNESS:
 * - Instantiated strictly per request (never shared across requests).
 * - Preserves multiple `Set-Cookie` headers for chunked sessions (`.0`, `.1`).
 * - Applies `Secure` automatically on HTTPS origins / forwarded HTTPS traffic.
 * - Sets `Cache-Control: private, no-store` whenever auth cookies mutate.
 */
export function createSupabaseCookieAdapter(request: Request, targetHeaders?: Headers): SupabaseCookieAdapter {
  const headers = targetHeaders ?? new Headers();
  const secure = isHttpsRequest(request);

  const initialCookies = parseCookieHeader(request.headers.get('Cookie') ?? '');
  const cookieMap = new Map<string, string>();

  for (const { name, value } of initialCookies) {
    cookieMap.set(name, value ?? '');
  }

  const setCookieMap = new Map<string, string>();

  for (const existingSetCookie of readSetCookieHeaders(headers)) {
    const cookieName = existingSetCookie.split('=')[0]?.trim();

    if (cookieName) {
      setCookieMap.set(cookieName, existingSetCookie);
    }
  }

  const cookies: CookieMethodsServer = {
    getAll() {
      return Array.from(cookieMap.entries()).map(([name, value]) => ({ name, value }));
    },
    setAll(cookiesToSet, headersToSet) {
      for (const { name, value, options } of cookiesToSet) {
        const normalizedOptions: CookieOptions = {
          path: '/',
          sameSite: 'lax',
          secure,
          ...options,
        };

        if (value === '' || normalizedOptions.maxAge === 0) {
          cookieMap.delete(name);
        } else {
          cookieMap.set(name, value);
        }

        setCookieMap.set(name, serializeCookieHeader(name, value, normalizedOptions));
      }

      headers.delete('Set-Cookie');

      for (const serializedCookie of setCookieMap.values()) {
        headers.append('Set-Cookie', serializedCookie);
      }

      if (headersToSet) {
        for (const [headerName, headerValue] of Object.entries(headersToSet)) {
          if (headerName.toLowerCase() !== 'set-cookie' && headerValue) {
            headers.set(headerName, headerValue);
          }
        }
      }

      if (cookiesToSet.length > 0 && !headers.has('Cache-Control')) {
        headers.set('Cache-Control', 'private, no-cache, no-store, must-revalidate');
      }
    },
  };

  return { cookies, headers };
}

/**
 * Explicitly clears all Supabase auth & PKCE cookies present on the incoming request.
 * Used during logout and when clearing corrupted/unrecoverable stale sessions.
 */
export function clearSupabaseAuthCookies(request: Request, adapter: SupabaseCookieAdapter): void {
  const incomingCookies = parseCookieHeader(request.headers.get('Cookie') ?? '');
  const secure = isHttpsRequest(request);

  const cookiesToClear = incomingCookies
    .filter(({ name }) => SUPABASE_AUTH_COOKIE_PATTERN.test(name))
    .map(({ name }) => ({
      name,
      value: '',
      options: {
        path: '/',
        sameSite: 'lax' as const,
        secure,
        maxAge: 0,
        expires: new Date(0),
      },
    }));

  if (cookiesToClear.length > 0) {
    adapter.cookies.setAll?.(cookiesToClear, {
      'Cache-Control': 'private, no-cache, no-store, must-revalidate',
    });
  }
}
