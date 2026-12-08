import type { User } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getAuthUser,
  getOptionalAuthUser,
  requireApiAuth,
  requireAuthUser,
  sanitizeRedirectPath,
  signOutUser,
} from './session';
import { createSupabaseCookieAdapter, readSetCookieHeaders } from '~/lib/.server/supabase/cookies';
import * as serverModule from '~/lib/.server/supabase/server';

const mockGetUser = vi.fn();
const mockGetSession = vi.fn();
const mockSignOut = vi.fn();

function setupMockServerClient(request: Request) {
  const cookieAdapter = createSupabaseCookieAdapter(request);
  const mockSupabase = {
    auth: {
      getUser: mockGetUser,
      getSession: mockGetSession,
      signOut: mockSignOut,
    },
  };

  vi.spyOn(serverModule, 'createServerSupabaseClient').mockReturnValue({
    supabase: mockSupabase as never,
    headers: cookieAdapter.headers,
    cookieAdapter,
  });

  return cookieAdapter;
}

const sampleUser: User = {
  id: 'usr_12345678-1111-2222-3333-444455556666',
  app_metadata: {},
  user_metadata: { full_name: 'Orix Developer', avatar_url: '/avatars/default-avatar.svg' },
  aud: 'authenticated',
  created_at: '2026-11-25T00:00:00.000Z',
  email: 'dev@orix.studio',
  email_confirmed_at: '2026-11-25T00:05:00.000Z',
};

describe('server auth session utilities (mocked Supabase Auth unit tests)', () => {
  beforeEach(() => {
    mockGetUser.mockReset();
    mockGetSession.mockReset();
    mockSignOut.mockReset();
    vi.stubEnv('SUPABASE_URL', 'https://orixproj.supabase.co');
    vi.stubEnv('SUPABASE_ANON_KEY', 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.anon-test-key-value');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('verifies identity using supabase.auth.getUser() and never trusts getSession() alone', async () => {
    const request = new Request('https://orix.dev/dashboard', {
      headers: { Cookie: 'sb-orixproj-auth-token=valid-cookie-jwt' },
    });
    setupMockServerClient(request);
    mockGetUser.mockResolvedValueOnce({ data: { user: sampleUser }, error: null });

    const resolution = await getAuthUser(request);

    expect(mockGetUser).toHaveBeenCalledTimes(1);
    expect(mockGetSession).not.toHaveBeenCalled();
    expect(resolution.user?.id).toBe(sampleUser.id);
    expect(resolution.publicUser).toEqual({
      id: sampleUser.id,
      email: 'dev@orix.studio',
      fullName: 'Orix Developer',
      avatarUrl: '/avatars/default-avatar.svg',
      emailConfirmedAt: '2026-11-25T00:05:00.000Z',
    });
  });

  it('propagates refreshed session cookies written during getUser()', async () => {
    const request = new Request('https://orix.dev/api/auth/session', {
      headers: { Cookie: 'sb-orixproj-auth-token=expiring-token' },
    });
    const cookieAdapter = setupMockServerClient(request);

    mockGetUser.mockImplementationOnce(async () => {
      await cookieAdapter.cookies.setAll?.(
        [
          { name: 'sb-orixproj-auth-token.0', value: 'rotated-part-0', options: { maxAge: 3600 } },
          { name: 'sb-orixproj-auth-token.1', value: 'rotated-part-1', options: { maxAge: 3600 } },
        ],
        { 'Cache-Control': 'private, no-cache, no-store, must-revalidate' },
      );
      return { data: { user: sampleUser }, error: null };
    });

    const resolution = await getAuthUser(request);
    const setCookies = readSetCookieHeaders(resolution.headers);

    expect(resolution.user?.id).toBe(sampleUser.id);
    expect(setCookies).toHaveLength(2);
    expect(setCookies[0]).toContain('rotated-part-0');
    expect(setCookies[1]).toContain('rotated-part-1');
    expect(resolution.headers.get('Cache-Control')).toContain('no-store');
  });

  it('clears stale cookies and fails closed when session is expired or permanently invalid (401)', async () => {
    const request = new Request('https://orix.dev/api/auth/session', {
      headers: { Cookie: 'sb-orixproj-auth-token=expired-unrefreshable-jwt' },
    });
    setupMockServerClient(request);
    mockGetUser.mockResolvedValueOnce({
      data: { user: null },
      error: { message: 'Invalid Refresh Token: Refresh Token Not Found', status: 401 },
    });

    const resolution = await getAuthUser(request);
    const setCookies = readSetCookieHeaders(resolution.headers);

    expect(resolution.user).toBeNull();
    expect(setCookies).toHaveLength(1);
    expect(setCookies[0]).toContain('sb-orixproj-auth-token=');
    expect(setCookies[0]).toContain('Max-Age=0');
  });

  it('validates explicit Bearer tokens through supabase.auth.getUser(token)', async () => {
    const request = new Request('https://orix.dev/api/auth/session', {
      headers: { Authorization: 'Bearer explicit-jwt-token' },
    });
    setupMockServerClient(request);
    mockGetUser.mockResolvedValueOnce({ data: { user: sampleUser }, error: null });

    const resolution = await getAuthUser(request);

    expect(mockGetUser).toHaveBeenCalledWith('explicit-jwt-token');
    expect(resolution.user?.id).toBe(sampleUser.id);
  });

  it('requireApiAuth rejects anonymous callers with HTTP 401 and ignores spoofed userId query params', async () => {
    const request = new Request('https://orix.dev/api/auth/session?userId=usr_spoofed_admin', {
      headers: { 'x-user-id': 'usr_spoofed_admin' },
    });
    setupMockServerClient(request);
    mockGetUser.mockResolvedValueOnce({ data: { user: null }, error: { message: 'Auth session missing', status: 400 } });

    let caughtResponse: Response | undefined;

    try {
      await requireApiAuth(request);
    } catch (error) {
      if (error instanceof Response) {
        caughtResponse = error;
      }
    }

    expect(caughtResponse).toBeInstanceOf(Response);
    expect(caughtResponse?.status).toBe(401);
    expect(caughtResponse?.headers.get('Cache-Control')).toBe('no-store');
    await expect(caughtResponse?.json()).resolves.toMatchObject({ code: 'AUTH_REQUIRED' });
  });

  it('requireAuthUser redirects unauthenticated page requests with sanitized redirectTo', async () => {
    const request = new Request('https://orix.dev/chat/abc-123?tab=code');
    setupMockServerClient(request);
    mockGetUser.mockResolvedValueOnce({ data: { user: null }, error: null });

    let thrownRedirect: Response | undefined;

    try {
      await requireAuthUser(request);
    } catch (error) {
      if (error instanceof Response) {
        thrownRedirect = error;
      }
    }

    expect(thrownRedirect?.status).toBe(302);
    expect(thrownRedirect?.headers.get('Location')).toBe('/auth/login?redirectTo=%2Fchat%2Fabc-123%3Ftab%3Dcode');
  });

  it('sanitizeRedirectPath blocks open redirects and protocol-relative URLs', () => {
    expect(sanitizeRedirectPath('/chat/123?foo=bar')).toBe('/chat/123?foo=bar');
    expect(sanitizeRedirectPath('https://evil.example/phish')).toBe('/');
    expect(sanitizeRedirectPath('//evil.example/phish')).toBe('/');
    expect(sanitizeRedirectPath('/\\evil.example')).toBe('/');
    expect(sanitizeRedirectPath('javascript:alert(1)')).toBe('/');
    expect(sanitizeRedirectPath('/safe\nheader-inject')).toBe('/');
  });

  it('signOutUser revokes Supabase session and clears all Supabase auth & PKCE cookies', async () => {
    const request = new Request('https://orix.dev/auth/logout', {
      method: 'POST',
      headers: {
        Cookie:
          'sb-orixproj-auth-token.0=part0; sb-orixproj-auth-token.1=part1; sb-orixproj-auth-token-code-verifier=pkce; unrelated=keepme',
      },
    });
    setupMockServerClient(request);
    mockSignOut.mockResolvedValueOnce({ error: null });

    const { headers } = await signOutUser(request);
    const setCookies = readSetCookieHeaders(headers);

    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(setCookies).toHaveLength(3);
    expect(setCookies.every((cookie) => cookie.includes('Max-Age=0'))).toBe(true);
    expect(setCookies.some((cookie) => cookie.includes('unrelated'))).toBe(false);
  });

  it('getOptionalAuthUser returns null gracefully when Supabase is not configured', async () => {
    vi.stubEnv('SUPABASE_URL', '');
    vi.stubEnv('SUPABASE_ANON_KEY', '');
    vi.stubEnv('VITE_SUPABASE_URL', '');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', '');
    const request = new Request('http://localhost:5173/');

    const res = await getOptionalAuthUser(request);

    expect(res).toMatchObject({
      configured: false,
      user: null,
      publicUser: null,
      supabase: null,
    });
  });
});
