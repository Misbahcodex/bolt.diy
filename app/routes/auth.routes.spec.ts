import type { User } from '@supabase/supabase-js';
import { createStaticHandler, RouterContextProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as indexRoute from './_index';
import * as accountRoute from './account';
import * as authSessionRoute from './api.auth.session';
import * as healthRoute from './api.health';
import * as callbackRoute from './auth.callback';
import * as loginRoute from './auth.login';
import * as logoutRoute from './auth.logout';
import * as signupRoute from './auth.signup';
import * as chatIdRoute from './chat.$id';
import * as forgotPasswordRoute from './auth.forgot-password';
import * as landingRoute from './landing';
import * as resetPasswordRoute from './auth.reset-password';
import * as signInRedirectRoute from './sign-in.redirect';
import * as signUpRedirectRoute from './sign-up.redirect';
import { createSupabaseCookieAdapter, readSetCookieHeaders } from '~/lib/.server/supabase/cookies';
import * as serverModule from '~/lib/.server/supabase/server';
import { withSecurity } from '~/lib/security';
import routes from '~/routes';

const mockGetUser = vi.fn();
const mockSignOut = vi.fn();
const mockSignInWithPassword = vi.fn();
const mockSignUp = vi.fn();
const mockExchangeCodeForSession = vi.fn();
const mockResetPasswordForEmail = vi.fn();
const mockUpdateUser = vi.fn();
const mockSignInWithOAuth = vi.fn();

const verifiedUser: User = {
  id: 'usr_99990000-aaaa-bbbb-cccc-111122223333',
  app_metadata: {},
  user_metadata: { full_name: 'Verified Engineer' },
  aud: 'authenticated',
  created_at: '2026-11-25T00:00:00.000Z',
  email: 'engineer@orix.studio',
  email_confirmed_at: '2026-11-25T00:05:00.000Z',
};

function createTestContext(withSupabaseEnv = true) {
  return Object.assign(new RouterContextProvider(), {
    clientAddress: '127.0.0.1',
    cloudflare: {
      env: withSupabaseEnv
        ? {
            SUPABASE_URL: 'https://orixproj.supabase.co',
            SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.anon-test-key-value',
          }
        : {},
    },
  });
}

describe('ORIX auth & route integration (React Router static handler tests)', () => {
  const sessionRouteEntry = routes.find((r) => r.file === 'routes/api.auth.session.ts');
  const loginRouteEntry = routes.find((r) => r.file === 'routes/auth.login.tsx');
  const signupRouteEntry = routes.find((r) => r.file === 'routes/auth.signup.tsx');
  const callbackRouteEntry = routes.find((r) => r.file === 'routes/auth.callback.tsx');
  const logoutRouteEntry = routes.find((r) => r.file === 'routes/auth.logout.ts');
  const accountRouteEntry = routes.find((r) => r.file === 'routes/account.tsx');
  const healthRouteEntry = routes.find((r) => r.file === 'routes/api.health.ts');

  const { queryRoute } = createStaticHandler([
    { path: '/', loader: landingRoute.loader },
    { path: '/studio', loader: indexRoute.loader },
    { path: '/chat/:id', loader: chatIdRoute.loader },
    { path: '/sign-in', loader: signInRedirectRoute.loader },
    { path: '/sign-up', loader: signUpRedirectRoute.loader },
    { path: '/auth/forgot-password', loader: forgotPasswordRoute.loader, action: forgotPasswordRoute.action },
    { path: '/auth/reset-password', loader: resetPasswordRoute.loader, action: resetPasswordRoute.action },
    { path: loginRouteEntry!.path!, loader: loginRoute.loader, action: loginRoute.action },
    { path: signupRouteEntry!.path!, loader: signupRoute.loader, action: signupRoute.action },
    { path: callbackRouteEntry!.path!, loader: callbackRoute.loader },
    { path: accountRouteEntry!.path!, loader: accountRoute.loader },
    { path: sessionRouteEntry!.path!, loader: authSessionRoute.loader },
    { path: logoutRouteEntry!.path!, loader: logoutRoute.loader, action: logoutRoute.action },
    { path: healthRouteEntry!.path!, loader: healthRoute.loader },
  ]);

  beforeEach(() => {
    mockGetUser.mockReset();
    mockSignOut.mockReset();
    mockSignInWithPassword.mockReset();
    mockSignUp.mockReset();
    mockExchangeCodeForSession.mockReset();
    mockResetPasswordForEmail.mockReset();
    mockUpdateUser.mockReset();
    mockSignInWithOAuth.mockReset();

    vi.stubEnv('SUPABASE_URL', '');
    vi.stubEnv('SUPABASE_ANON_KEY', '');
    vi.stubEnv('VITE_SUPABASE_URL', '');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', '');

    vi.spyOn(serverModule, 'createServerSupabaseClient').mockImplementation((request: Request) => {
      const cookieAdapter = createSupabaseCookieAdapter(request);

      const mockSupabase = {
        auth: {
          getUser: async (token?: string) => mockGetUser(token, cookieAdapter),
          signOut: async () => mockSignOut(),
          signInWithPassword: async (creds: unknown) => mockSignInWithPassword(creds, cookieAdapter),
          signUp: async (payload: unknown) => mockSignUp(payload, cookieAdapter),
          exchangeCodeForSession: async (code: string) => mockExchangeCodeForSession(code, cookieAdapter),
          resetPasswordForEmail: async (email: string, opts: unknown) => mockResetPasswordForEmail(email, opts),
          updateUser: async (attrs: unknown) => mockUpdateUser(attrs),
          signInWithOAuth: async (opts: unknown) => mockSignInWithOAuth(opts),
        },
      };

      return {
        supabase: mockSupabase as never,
        headers: cookieAdapter.headers,
        cookieAdapter,
      };
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('registers /api/auth/session and /auth/logout in app/routes.ts', () => {
    expect(sessionRouteEntry?.path).toBe('/api/auth/session');
    expect(logoutRouteEntry?.path).toBe('/auth/logout');
  });

  it('rejects unauthenticated requests to /api/auth/session with 401 Unauthorized', async () => {
    mockGetUser.mockResolvedValueOnce({ data: { user: null }, error: { message: 'No session', status: 400 } });

    const response = (await queryRoute(new Request('https://orix.dev/api/auth/session?userId=spoofed'), {
      requestContext: createTestContext(true),
    })) as Response;

    expect(response.status).toBe(401);
    expect(response.headers.get('X-Frame-Options')).toBe('DENY');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    await expect(response.json()).resolves.toMatchObject({ code: 'AUTH_REQUIRED' });
  });

  it('returns the server-verified user and propagates refreshed Set-Cookie headers on /api/auth/session', async () => {
    mockGetUser.mockImplementationOnce(async (_token, cookieAdapter) => {
      await cookieAdapter.cookies.setAll?.(
        [
          { name: 'sb-orixproj-auth-token.0', value: 'new-chunk-0', options: { maxAge: 3600 } },
          { name: 'sb-orixproj-auth-token.1', value: 'new-chunk-1', options: { maxAge: 3600 } },
        ],
        {},
      );
      return { data: { user: verifiedUser }, error: null };
    });

    const response = (await queryRoute(
      new Request('https://orix.dev/api/auth/session?userId=attacker-id', {
        headers: { Cookie: 'sb-orixproj-auth-token.0=old-0; sb-orixproj-auth-token.1=old-1' },
      }),
      { requestContext: createTestContext(true) },
    )) as Response;

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      authenticated: true,
      user: {
        id: verifiedUser.id,
        email: 'engineer@orix.studio',
        fullName: 'Verified Engineer',
        avatarUrl: null,
        emailConfirmedAt: '2026-11-25T00:05:00.000Z',
      },
    });

    const setCookies = readSetCookieHeaders(response.headers);
    expect(setCookies).toHaveLength(2);
    expect(setCookies[0]).toContain('new-chunk-0');
    expect(setCookies[1]).toContain('new-chunk-1');
  });

  it('isolates concurrent requests from two distinct users on /api/auth/session', async () => {
    const userA: User = { ...verifiedUser, id: 'user-aaa', email: 'a@orix.studio' };
    const userB: User = { ...verifiedUser, id: 'user-bbb', email: 'b@orix.studio' };

    mockGetUser.mockImplementation(async (_token, cookieAdapter) => {
      const cookies = await cookieAdapter.cookies.getAll();
      const sessionCookie = cookies.find((c: { name: string }) => c.name === 'sb-orixproj-auth-token')?.value;

      if (sessionCookie === 'token-a') {
        return { data: { user: userA }, error: null };
      }

      if (sessionCookie === 'token-b') {
        return { data: { user: userB }, error: null };
      }

      return { data: { user: null }, error: null };
    });

    const [resA, resB] = (await Promise.all([
      queryRoute(
        new Request('https://orix.dev/api/auth/session', {
          headers: { Cookie: 'sb-orixproj-auth-token=token-a' },
        }),
        { requestContext: createTestContext(true) },
      ),
      queryRoute(
        new Request('https://orix.dev/api/auth/session', {
          headers: { Cookie: 'sb-orixproj-auth-token=token-b' },
        }),
        { requestContext: createTestContext(true) },
      ),
    ])) as [Response, Response];

    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);
    await expect(resA.json()).resolves.toMatchObject({ user: { id: 'user-aaa', email: 'a@orix.studio' } });
    await expect(resB.json()).resolves.toMatchObject({ user: { id: 'user-bbb', email: 'b@orix.studio' } });
  });

  it('blocks GET logout (405) and cross-site POST logout CSRF (403)', async () => {
    const getRes = (await queryRoute(new Request('https://orix.dev/auth/logout', { method: 'GET' }), {
      requestContext: createTestContext(true),
    })) as Response;
    expect(getRes.status).toBe(405);

    const csrfFetchSiteRes = (await queryRoute(
      new Request('https://orix.dev/auth/logout', {
        method: 'POST',
        headers: { 'Sec-Fetch-Site': 'cross-site' },
      }),
      { requestContext: createTestContext(true) },
    )) as Response;
    expect(csrfFetchSiteRes.status).toBe(403);

    const csrfOriginRes = (await queryRoute(
      new Request('https://orix.dev/auth/logout', {
        method: 'POST',
        headers: { Origin: 'https://attacker.example' },
      }),
      { requestContext: createTestContext(true) },
    )) as Response;
    expect(csrfOriginRes.status).toBe(403);
    expect(mockSignOut).not.toHaveBeenCalled();
  });

  it('POST /auth/logout clears auth cookies and prevents open redirects', async () => {
    mockSignOut.mockResolvedValueOnce({ error: null });

    const response = (await queryRoute(
      new Request('https://orix.dev/auth/logout?redirectTo=https://evil.example/steal', {
        method: 'POST',
        headers: {
          Origin: 'https://orix.dev',
          'Sec-Fetch-Site': 'same-origin',
          Cookie: 'sb-orixproj-auth-token.0=part0; sb-orixproj-auth-token.1=part1',
        },
      }),
      { requestContext: createTestContext(true) },
    )) as Response;

    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe('/');

    const setCookies = readSetCookieHeaders(response.headers);
    expect(setCookies).toHaveLength(2);
    expect(setCookies.every((cookie) => cookie.includes('Max-Age=0'))).toBe(true);
  });

  it('serves public landing page at / when logged out, redirects authenticated users to /studio, and protects /studio', async () => {
    // 1. Logged out on / -> 200 public landing page
    mockGetUser.mockResolvedValueOnce({ data: { user: null }, error: { message: 'Missing', status: 400 } });
    const publicLandingResponse = (await queryRoute(new Request('http://localhost:5173/'), {
      requestContext: createTestContext(true),
    })) as Response;
    expect(publicLandingResponse.status).toBe(200);
    await expect(publicLandingResponse.json()).resolves.toMatchObject({ authenticated: false });

    // 2. Logged in on / -> 302 redirect to /studio (no loop)
    mockGetUser.mockResolvedValueOnce({ data: { user: verifiedUser }, error: null });
    const authedLandingResponse = (await queryRoute(
      new Request('http://localhost:5173/', {
        headers: { Cookie: 'sb-orixproj-auth-token=good-jwt' },
      }),
      { requestContext: createTestContext(true) },
    )) as Response;
    expect(authedLandingResponse.status).toBe(302);
    expect(authedLandingResponse.headers.get('Location')).toBe('/studio');

    // 3. Expired session on / -> clears stale cookies and serves landing page cleanly
    mockGetUser.mockResolvedValueOnce({ data: { user: null }, error: { message: 'Expired', status: 401 } });
    const expiredLandingResponse = (await queryRoute(
      new Request('http://localhost:5173/', {
        headers: { Cookie: 'sb-orixproj-auth-token=expired-jwt' },
      }),
      { requestContext: createTestContext(true) },
    )) as Response;
    expect(expiredLandingResponse.status).toBe(200);
    expect(readSetCookieHeaders(expiredLandingResponse.headers)[0]).toContain('Max-Age=0');

    // 4. Logged out on /studio -> 302 redirect to /auth/login?redirectTo=%2Fstudio
    mockGetUser.mockResolvedValueOnce({ data: { user: null }, error: { message: 'Missing', status: 400 } });
    const unauthStudioResponse = (await queryRoute(new Request('http://localhost:5173/studio'), {
      requestContext: createTestContext(true),
    })) as Response;
    expect(unauthStudioResponse.status).toBe(302);
    expect(unauthStudioResponse.headers.get('Location')).toBe('/auth/login?redirectTo=%2Fstudio');

    // 5. Logged in on /studio -> 200 workspace access
    mockGetUser.mockResolvedValueOnce({ data: { user: verifiedUser }, error: null });
    const authStudioResponse = (await queryRoute(
      new Request('http://localhost:5173/studio', {
        headers: { Cookie: 'sb-orixproj-auth-token=good-jwt' },
      }),
      { requestContext: createTestContext(true) },
    )) as Response;
    expect(authStudioResponse.status).toBe(200);
    await expect(authStudioResponse.json()).resolves.toMatchObject({
      user: { id: verifiedUser.id, email: 'engineer@orix.studio' },
    });

    const healthResponse = (await queryRoute(new Request('http://localhost:5173/api/health'), {
      requestContext: createTestContext(false),
    })) as Response;
    expect(healthResponse.status).toBe(200);
    await expect(healthResponse.json()).resolves.toMatchObject({ status: 'healthy' });
  });

  it('fails closed if withSecurity is mistakenly called with requireAuth: true', async () => {
    const handler = withSecurity(async () => new Response('should not execute'), {
      requireAuth: true as never,
      rateLimit: false,
    });

    await expect(
      handler({
        request: new Request('https://orix.dev/api/test'),
        context: createTestContext(true),
        params: {},
      } as never),
    ).rejects.toThrow(/use withAuthenticatedApi/i);
  });

  // --------------------------------------------------------------------------
  // S1-06: Auth Entry Routes (/auth/login, /auth/signup, /auth/callback, /account)
  // --------------------------------------------------------------------------

  it('registers /auth/login, /auth/signup, /auth/callback, and /account in app/routes.ts', () => {
    expect(loginRouteEntry?.path).toBe('/auth/login');
    expect(signupRouteEntry?.path).toBe('/auth/signup');
    expect(callbackRouteEntry?.path).toBe('/auth/callback');
    expect(accountRouteEntry?.path).toBe('/account');
  });

  it('redirects already-authenticated users away from /auth/login and /auth/signup to sanitized destination', async () => {
    mockGetUser.mockResolvedValue({ data: { user: verifiedUser }, error: null });

    const loginRes = (await queryRoute(
      new Request('https://orix.dev/auth/login?redirectTo=/chat/42'),
      { requestContext: createTestContext(true) },
    )) as Response;
    expect(loginRes.status).toBe(302);
    expect(loginRes.headers.get('Location')).toBe('/chat/42');

    const signupOpenRedirectRes = (await queryRoute(
      new Request('https://orix.dev/auth/signup?redirectTo=https://evil.example/steal'),
      { requestContext: createTestContext(true) },
    )) as Response;
    expect(signupOpenRedirectRes.status).toBe(302);
    expect(signupOpenRedirectRes.headers.get('Location')).toBe('/studio');
  });

  it('POST /auth/login succeeds, verifies via getUser(), writes session cookies, and sanitizes redirectTo', async () => {
    mockSignInWithPassword.mockImplementationOnce(async (_creds, cookieAdapter) => {
      await cookieAdapter.cookies.setAll?.(
        [
          { name: 'sb-orixproj-auth-token.0', value: 'login-chunk-0', options: { maxAge: 3600 } },
          { name: 'sb-orixproj-auth-token.1', value: 'login-chunk-1', options: { maxAge: 3600 } },
        ],
        {},
      );
      return { data: { user: verifiedUser, session: { access_token: 'tok' } }, error: null };
    });
    mockGetUser.mockResolvedValueOnce({ data: { user: verifiedUser }, error: null });

    const formData = new FormData();
    formData.set('email', 'engineer@orix.studio');
    formData.set('password', 'correct-password');
    formData.set('redirectTo', '/account');

    const res = (await queryRoute(
      new Request('https://orix.dev/auth/login', {
        method: 'POST',
        headers: { Origin: 'https://orix.dev', 'Sec-Fetch-Site': 'same-origin' },
        body: formData,
      }),
      { requestContext: createTestContext(true) },
    )) as Response;

    expect(mockSignInWithPassword).toHaveBeenCalledWith(
      { email: 'engineer@orix.studio', password: 'correct-password' },
      expect.anything(),
    );
    expect(mockGetUser).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/account');

    const setCookies = readSetCookieHeaders(res.headers);
    expect(setCookies).toHaveLength(2);
    expect(setCookies[0]).toContain('login-chunk-0');
    expect(setCookies[1]).toContain('login-chunk-1');
  });

  it('POST /auth/login rejects invalid credentials with HTTP 401 and clean error message', async () => {
    mockSignInWithPassword.mockResolvedValueOnce({
      data: { user: null, session: null },
      error: { message: 'Invalid login credentials', code: 'invalid_credentials', status: 400 },
    });

    const formData = new FormData();
    formData.set('email', 'engineer@orix.studio');
    formData.set('password', 'wrong-password');

    const res = (await queryRoute(
      new Request('https://orix.dev/auth/login', {
        method: 'POST',
        headers: { Origin: 'https://orix.dev' },
        body: formData,
      }),
      { requestContext: createTestContext(true) },
    )) as Response;

    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toMatchObject({
      error: 'Invalid email or password. Please check your credentials and try again.',
      values: { email: 'engineer@orix.studio' },
    });
  });

  it('POST /auth/signup handles confirmation-pending signup, instant-session signup, and duplicate accounts', async () => {
    // 1. Confirmation required (user created, no session)
    mockSignUp.mockResolvedValueOnce({
      data: { user: { ...verifiedUser, identities: [{ id: 'ident-1' }] }, session: null },
      error: null,
    });

    const confirmForm = new FormData();
    confirmForm.set('email', 'new@orix.studio');
    confirmForm.set('password', 'secret123');
    confirmForm.set('confirmPassword', 'secret123');
    confirmForm.set('redirectTo', '//evil.example');

    const confirmRes = (await queryRoute(
      new Request('https://orix.dev/auth/signup', {
        method: 'POST',
        headers: { Origin: 'https://orix.dev' },
        body: confirmForm,
      }),
      { requestContext: createTestContext(true) },
    )) as Response;

    expect(mockSignUp).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'new@orix.studio',
        options: { emailRedirectTo: 'https://orix.dev/auth/callback?next=%2Fstudio' },
      }),
      expect.anything(),
    );
    expect(confirmRes.status).toBe(200);
    await expect(confirmRes.json()).resolves.toMatchObject({
      verificationPending: {
        email: 'new@orix.studio',
      },
    });

    // 2. Duplicate email error
    mockSignUp.mockResolvedValueOnce({
      data: { user: null, session: null },
      error: { message: 'User already registered', code: 'user_already_exists', status: 422 },
    });

    const dupForm = new FormData();
    dupForm.set('email', 'existing@orix.studio');
    dupForm.set('password', 'secret123');
    dupForm.set('confirmPassword', 'secret123');

    const dupRes = (await queryRoute(
      new Request('https://orix.dev/auth/signup', {
        method: 'POST',
        headers: { Origin: 'https://orix.dev' },
        body: dupForm,
      }),
      { requestContext: createTestContext(true) },
    )) as Response;

    expect(dupRes.status).toBe(409);
    await expect(dupRes.json()).resolves.toMatchObject({
      error: 'An account with this email already exists. Try signing in instead.',
    });

    // 3. Enumeration-safe synthetic empty identities response
    mockSignUp.mockResolvedValueOnce({
      data: { user: { ...verifiedUser, identities: [] }, session: null },
      error: null,
    });

    const enumRes = (await queryRoute(
      new Request('https://orix.dev/auth/signup', {
        method: 'POST',
        headers: { Origin: 'https://orix.dev' },
        body: dupForm,
      }),
      { requestContext: createTestContext(true) },
    )) as Response;

    expect(enumRes.status).toBe(409);
  });

  it('GET /auth/callback exchanges valid code, sets cookies, verifies getUser(), and prevents open redirects', async () => {
    mockExchangeCodeForSession.mockImplementationOnce(async (_code, cookieAdapter) => {
      await cookieAdapter.cookies.setAll?.(
        [{ name: 'sb-orixproj-auth-token', value: 'callback-session-jwt', options: { maxAge: 3600 } }],
        {},
      );
      return { data: { user: verifiedUser, session: { access_token: 'tok' } }, error: null };
    });
    mockGetUser.mockResolvedValueOnce({ data: { user: verifiedUser }, error: null });

    const res = (await queryRoute(
      new Request('https://orix.dev/auth/callback?code=valid-pkce-code&next=/account'),
      { requestContext: createTestContext(true) },
    )) as Response;

    expect(mockExchangeCodeForSession).toHaveBeenCalledWith('valid-pkce-code', expect.anything());
    expect(mockGetUser).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/account');
    expect(readSetCookieHeaders(res.headers)[0]).toContain('callback-session-jwt');

    // Open redirect attempt in callback `next` falls back to `/studio`
    mockExchangeCodeForSession.mockResolvedValueOnce({ data: { user: verifiedUser, session: {} }, error: null });
    mockGetUser.mockResolvedValueOnce({ data: { user: verifiedUser }, error: null });

    const evilNextRes = (await queryRoute(
      new Request('https://orix.dev/auth/callback?code=valid-pkce-code&next=https://evil.example'),
      { requestContext: createTestContext(true) },
    )) as Response;
    expect(evilNextRes.status).toBe(302);
    expect(evilNextRes.headers.get('Location')).toBe('/studio');
  });

  it('GET /auth/callback handles invalid/expired codes and clears stale cookies', async () => {
    mockExchangeCodeForSession.mockResolvedValueOnce({
      data: { user: null, session: null },
      error: { message: 'Token has expired or is invalid', code: 'otp_expired', status: 400 },
    });

    const expiredRes = (await queryRoute(
      new Request('https://orix.dev/auth/callback?code=expired-code', {
        headers: { Cookie: 'sb-orixproj-auth-token-code-verifier=stale-pkce' },
      }),
      { requestContext: createTestContext(true) },
    )) as Response;

    expect(expiredRes.status).toBe(400);
    await expect(expiredRes.json()).resolves.toMatchObject({
      error: expect.stringMatching(/invalid or has expired/i),
    });
    expect(readSetCookieHeaders(expiredRes.headers)[0]).toContain('Max-Age=0');

    const missingCodeRes = (await queryRoute(new Request('https://orix.dev/auth/callback'), {
      requestContext: createTestContext(true),
    })) as Response;
    expect(missingCodeRes.status).toBe(400);
  });

  it('protects /account SSR route against unauthenticated & expired sessions, and allows authenticated users', async () => {
    // 1. Unauthenticated redirect
    mockGetUser.mockResolvedValueOnce({ data: { user: null }, error: { message: 'Missing', status: 400 } });
    const unauthRes = (await queryRoute(new Request('https://orix.dev/account'), {
      requestContext: createTestContext(true),
    })) as Response;
    expect(unauthRes.status).toBe(302);
    expect(unauthRes.headers.get('Location')).toBe('/auth/login?redirectTo=%2Faccount');

    // 2. Expired session clears cookies and redirects
    mockGetUser.mockResolvedValueOnce({
      data: { user: null },
      error: { message: 'Expired', status: 401 },
    });
    const expiredRes = (await queryRoute(
      new Request('https://orix.dev/account', {
        headers: { Cookie: 'sb-orixproj-auth-token=dead-jwt' },
      }),
      { requestContext: createTestContext(true) },
    )) as Response;
    expect(expiredRes.status).toBe(302);
    expect(expiredRes.headers.get('Location')).toBe('/auth/login?redirectTo=%2Faccount');
    expect(readSetCookieHeaders(expiredRes.headers)[0]).toContain('Max-Age=0');

    // 3. Authenticated access succeeds
    mockGetUser.mockResolvedValueOnce({ data: { user: verifiedUser }, error: null });
    const authRes = (await queryRoute(
      new Request('https://orix.dev/account', {
        headers: { Cookie: 'sb-orixproj-auth-token=good-jwt' },
      }),
      { requestContext: createTestContext(true) },
    )) as Response;
    expect(authRes.status).toBe(200);
    await expect(authRes.json()).resolves.toMatchObject({
      user: { id: verifiedUser.id, email: 'engineer@orix.studio' },
    });
  });

  it('protects /chat/:id against unauthenticated visitors and preserves workbench loader payload for authenticated users', async () => {
    mockGetUser.mockResolvedValueOnce({ data: { user: null }, error: { message: 'Missing', status: 400 } });

    const unauthChatRes = (await queryRoute(new Request('http://localhost:5173/chat/demo-123'), {
      requestContext: createTestContext(true),
    })) as Response;
    expect(unauthChatRes.status).toBe(302);
    expect(unauthChatRes.headers.get('Location')).toBe('/auth/login?redirectTo=%2Fchat%2Fdemo-123');

    mockGetUser.mockResolvedValueOnce({ data: { user: verifiedUser }, error: null });

    const authChatRes = (await queryRoute(
      new Request('http://localhost:5173/chat/demo-123', {
        headers: { Cookie: 'sb-orixproj-auth-token=good-jwt' },
      }),
      { requestContext: createTestContext(true) },
    )) as Response;
    expect(authChatRes.status).toBe(200);
    await expect(authChatRes.json()).resolves.toMatchObject({
      id: 'demo-123',
      user: { id: verifiedUser.id, email: 'engineer@orix.studio' },
    });
  });

  it('redirects /sign-in and /sign-up cleanly and handles password recovery & reset lifecycle', async () => {
    const signInAliasRes = (await queryRoute(new Request('https://orix.dev/sign-in?redirectTo=%2Fstudio'), {
      requestContext: createTestContext(true),
    })) as Response;
    expect(signInAliasRes.status).toBe(302);
    expect(signInAliasRes.headers.get('Location')).toBe('/auth/login?redirectTo=%2Fstudio');

    const signUpAliasRes = (await queryRoute(new Request('https://orix.dev/sign-up'), {
      requestContext: createTestContext(true),
    })) as Response;
    expect(signUpAliasRes.status).toBe(302);
    expect(signUpAliasRes.headers.get('Location')).toBe('/auth/signup');

    // Forgot password prevents email enumeration cleanly
    mockResetPasswordForEmail.mockResolvedValueOnce({ data: {}, error: null });
    const forgotForm = new FormData();
    forgotForm.set('email', 'engineer@orix.studio');
    const forgotRes = (await queryRoute(
      new Request('https://orix.dev/auth/forgot-password', {
        method: 'POST',
        headers: { Origin: 'https://orix.dev', 'Sec-Fetch-Site': 'same-origin' },
        body: forgotForm,
      }),
      { requestContext: createTestContext(true) },
    )) as Response;
    expect(forgotRes.status).toBe(200);
    expect(mockResetPasswordForEmail).toHaveBeenCalledWith('engineer@orix.studio', {
      redirectTo: 'https://orix.dev/auth/callback?next=%2Fauth%2Freset-password',
    });

    // Callback with recovery redirects safely to /auth/reset-password
    mockExchangeCodeForSession.mockResolvedValueOnce({ data: { session: { access_token: 'rec' } }, error: null });
    mockGetUser.mockResolvedValueOnce({ data: { user: verifiedUser }, error: null });
    const callbackRecoveryRes = (await queryRoute(
      new Request('https://orix.dev/auth/callback?code=rec-code&next=%2Fauth%2Freset-password'),
      { requestContext: createTestContext(true) },
    )) as Response;
    expect(callbackRecoveryRes.status).toBe(302);
    expect(callbackRecoveryRes.headers.get('Location')).toBe('/auth/reset-password');

    // Reset password without valid session returns 401 token expired state
    mockGetUser.mockResolvedValueOnce({ data: { user: null }, error: { message: 'Missing', status: 401 } });
    const expiredResetLoader = (await queryRoute(new Request('https://orix.dev/auth/reset-password'), {
      requestContext: createTestContext(true),
    })) as Response;
    expect(expiredResetLoader.status).toBe(401);
    await expect(expiredResetLoader.json()).resolves.toMatchObject({ hasSession: false });

    // Valid reset password updates password and redirects to /studio
    mockGetUser.mockResolvedValueOnce({ data: { user: verifiedUser }, error: null });
    mockUpdateUser.mockResolvedValueOnce({ data: { user: verifiedUser }, error: null });
    const resetForm = new FormData();
    resetForm.set('password', 'new-secure-password');
    resetForm.set('confirmPassword', 'new-secure-password');
    const resetActionRes = (await queryRoute(
      new Request('https://orix.dev/auth/reset-password', {
        method: 'POST',
        headers: { Origin: 'https://orix.dev', 'Sec-Fetch-Site': 'same-origin', Cookie: 'sb-orixproj-auth-token=good' },
        body: resetForm,
      }),
      { requestContext: createTestContext(true) },
    )) as Response;
    expect(resetActionRes.status).toBe(302);
    expect(resetActionRes.headers.get('Location')).toBe('/studio');
  });
});
