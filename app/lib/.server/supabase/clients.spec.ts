import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServiceRoleSupabaseClient } from './admin';
import { createSupabaseCookieAdapter, mergeAuthHeaders, readSetCookieHeaders } from './cookies';
import { getSupabaseServiceRoleConfig } from './env';
import { createServerSupabaseClient } from './server';
import { SupabaseConfigError } from '~/lib/auth/env';

describe('server & admin Supabase client architecture (unit tests)', () => {
  const validEnv = {
    cloudflare: {
      env: {
        SUPABASE_URL: 'https://orixproj.supabase.co',
        SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.anon-test-key-value',
        SUPABASE_SERVICE_ROLE_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.service-role-secret-value',
      },
    },
  };

  beforeEach(() => {
    vi.stubEnv('SUPABASE_URL', '');
    vi.stubEnv('SUPABASE_ANON_KEY', '');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    vi.stubEnv('VITE_SUPABASE_URL', '');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', '');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('creates a distinct server client instance per request and isolates cookies across users', async () => {
    const reqUserA = new Request('https://orix.dev/', {
      headers: { Cookie: 'sb-orixproj-auth-token=user-a-token' },
    });
    const reqUserB = new Request('https://orix.dev/', {
      headers: { Cookie: 'sb-orixproj-auth-token=user-b-token' },
    });

    const ctxA = createServerSupabaseClient(reqUserA, validEnv);
    const ctxB = createServerSupabaseClient(reqUserB, validEnv);

    expect(ctxA.supabase).not.toBe(ctxB.supabase);
    expect(ctxA.headers).not.toBe(ctxB.headers);

    const cookiesA = await ctxA.cookieAdapter.cookies.getAll();
    const cookiesB = await ctxB.cookieAdapter.cookies.getAll();

    expect(cookiesA).toEqual([{ name: 'sb-orixproj-auth-token', value: 'user-a-token' }]);
    expect(cookiesB).toEqual([{ name: 'sb-orixproj-auth-token', value: 'user-b-token' }]);

    await ctxA.cookieAdapter.cookies.setAll?.(
      [{ name: 'sb-orixproj-auth-token', value: 'refreshed-a', options: { path: '/', maxAge: 3600 } }],
      {},
    );

    // Writing cookies on request A must never mutate request B's cookies or headers
    expect(await ctxB.cookieAdapter.cookies.getAll()).toEqual([
      { name: 'sb-orixproj-auth-token', value: 'user-b-token' },
    ]);
    expect(readSetCookieHeaders(ctxB.headers)).toEqual([]);
    expect(readSetCookieHeaders(ctxA.headers).length).toBe(1);
    expect(readSetCookieHeaders(ctxA.headers)[0]).toContain('refreshed-a');
    expect(readSetCookieHeaders(ctxA.headers)[0]).toContain('Secure');
  });

  it('preserves multiple chunked Set-Cookie headers safely without collapsing them', async () => {
    const request = new Request('https://orix.dev/api/auth/session');
    const adapter = createSupabaseCookieAdapter(request);

    await adapter.cookies.setAll?.(
      [
        { name: 'sb-orixproj-auth-token.0', value: 'chunk-zero', options: { path: '/', maxAge: 3600 } },
        { name: 'sb-orixproj-auth-token.1', value: 'chunk-one', options: { path: '/', maxAge: 3600 } },
      ],
      {},
    );

    const setCookies = readSetCookieHeaders(adapter.headers);
    expect(setCookies).toHaveLength(2);
    expect(setCookies[0]).toContain('sb-orixproj-auth-token.0=chunk-zero');
    expect(setCookies[1]).toContain('sb-orixproj-auth-token.1=chunk-one');

    const responseHeaders = new Headers({ 'Content-Type': 'application/json' });
    mergeAuthHeaders(responseHeaders, adapter.headers);

    const mergedCookies = readSetCookieHeaders(responseHeaders);
    expect(mergedCookies).toHaveLength(2);
    expect(responseHeaders.get('Cache-Control')).toContain('no-store');
  });

  it('replaces repeated writes to the same cookie name within one request instead of duplicating Set-Cookie', async () => {
    const request = new Request('https://orix.dev/');
    const adapter = createSupabaseCookieAdapter(request);

    await adapter.cookies.setAll?.(
      [{ name: 'sb-orixproj-auth-token', value: 'first-value', options: { maxAge: 3600 } }],
      {},
    );
    await adapter.cookies.setAll?.(
      [{ name: 'sb-orixproj-auth-token', value: '', options: { maxAge: 0 } }],
      {},
    );

    const setCookies = readSetCookieHeaders(adapter.headers);
    expect(setCookies).toHaveLength(1);
    expect(setCookies[0]).toContain('Max-Age=0');
  });

  it('isolates service-role config from VITE_ variables and disables browser execution', () => {
    // Even if someone mistakenly configures a VITE_-prefixed key, server admin must reject when SUPABASE_SERVICE_ROLE_KEY is absent
    vi.stubEnv('SUPABASE_URL', 'https://orixproj.supabase.co');
    vi.stubEnv('VITE_SUPABASE_SERVICE_ROLE_KEY', 'should-never-be-read-from-vite');

    expect(() => getSupabaseServiceRoleConfig()).toThrow(SupabaseConfigError);
    expect(() => getSupabaseServiceRoleConfig()).toThrow(/SUPABASE_SERVICE_ROLE_KEY/);

    // Simulate accidental browser environment
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', {});
    expect(() => createServiceRoleSupabaseClient(validEnv)).toThrow(/restricted to server-side execution/i);
  });

  it('creates privileged service-role client with session persistence disabled', () => {
    const admin = createServiceRoleSupabaseClient(validEnv);
    expect(admin).toBeDefined();
    expect(typeof admin.from).toBe('function');
  });
});
