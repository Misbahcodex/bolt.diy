import type { User } from '@supabase/supabase-js';
import { createStaticHandler, RouterContextProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as gitProxyRoute from './api.git-proxy.$';
import * as webSearchRoute from './api.web-search';
import { createSupabaseCookieAdapter } from '~/lib/.server/supabase/cookies';
import * as serverModule from '~/lib/.server/supabase/server';

const { queryRoute } = createStaticHandler([
  { path: '/api/git-proxy/*', loader: gitProxyRoute.loader, action: gitProxyRoute.action },
  { path: '/api/web-search', action: webSearchRoute.action },
]);

const mockFetch = vi.fn<typeof fetch>();
const mockGetUser = vi.fn();

const userA: User = {
  id: 'usr_proxy_a',
  app_metadata: {},
  user_metadata: {},
  aud: 'authenticated',
  created_at: '2026-12-01T00:00:00.000Z',
  email: 'a@orix.studio',
  email_confirmed_at: '2026-12-01T00:00:00.000Z',
};

const userB: User = {
  ...userA,
  id: 'usr_proxy_b',
  email: 'b@orix.studio',
};

function makeContext() {
  return Object.assign(new RouterContextProvider(), {
    cloudflare: {
      env: {
        SUPABASE_URL: 'https://orixproj.supabase.co',
        SUPABASE_ANON_KEY: 'anon-test-key',
      },
    },
  });
}

describe('open proxy hardening (api.git-proxy.$ and api.web-search)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', mockFetch);
    mockFetch.mockReset();
    mockGetUser.mockReset();
    mockGetUser.mockResolvedValue({ data: { user: userA }, error: null });

    vi.spyOn(serverModule, 'createServerSupabaseClient').mockImplementation((request: Request) => {
      const cookieAdapter = createSupabaseCookieAdapter(request);
      return {
        supabase: { auth: { getUser: mockGetUser } } as never,
        headers: cookieAdapter.headers,
        cookieAdapter,
      };
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('rejects non-allowlisted hosts on /api/git-proxy/*', async () => {
    const res = (await queryRoute(
      new Request('https://orix.dev/api/git-proxy/evil.example.com/repo.git/info/refs', {
        headers: { Cookie: 'sb-orixproj-auth-token=user-a' },
      }),
      { requestContext: makeContext() },
    )) as Response;

    expect([400, 403]).toContain(res.status);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('uses manual redirects, validates redirect targets, caps redirect hops, strips sensitive headers, and enforces size cap', async () => {
    // 1. Redirect to private IP is rejected
    mockFetch.mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { Location: 'http://127.0.0.1/secret' } }),
    );

    const ssrfRedirect = (await queryRoute(
      new Request('https://orix.dev/api/git-proxy/github.com/octocat/repo.git/info/refs', {
        headers: { Cookie: 'sb-orixproj-auth-token=user-a', 'X-Forwarded-For': '9.9.9.9' },
      }),
      { requestContext: makeContext() },
    )) as Response;

    expect([400, 403]).toContain(ssrfRedirect.status);

    const firstFetchInit = mockFetch.mock.calls[0]?.[1];
    expect(firstFetchInit?.redirect).toBe('manual');

    const forwardedHeaders = new Headers(firstFetchInit?.headers);
    expect(forwardedHeaders.get('cookie')).toBeNull();
    expect(forwardedHeaders.get('x-forwarded-for')).toBeNull();

    // 2. More than 3 redirects rejected
    mockFetch.mockReset();
    mockFetch.mockImplementation(
      async () => new Response(null, { status: 302, headers: { Location: 'https://github.com/next' } }),
    );

    const tooManyRedirects = (await queryRoute(
      new Request('https://orix.dev/api/git-proxy/github.com/octocat/repo.git/info/refs', {
        headers: { Cookie: 'sb-orixproj-auth-token=user-a' },
      }),
      { requestContext: makeContext() },
    )) as Response;
    expect(tooManyRedirects.status).toBeGreaterThanOrEqual(400);
    expect(mockFetch.mock.calls.length).toBeLessThanOrEqual(4);

    // 3. Oversized response rejected
    mockFetch.mockReset();
    mockFetch.mockResolvedValueOnce(
      new Response('ok', {
        status: 200,
        headers: { 'Content-Length': String(100 * 1024 * 1024) },
      }),
    );

    const oversized = (await queryRoute(
      new Request('https://orix.dev/api/git-proxy/github.com/octocat/repo.git/info/refs', {
        headers: { Cookie: 'sb-orixproj-auth-token=user-a' },
      }),
      { requestContext: makeContext() },
    )) as Response;
    expect([413, 502]).toContain(oversized.status);
  });

  it('enforces per-user rate limit on /api/git-proxy/* so user A hitting 429 does not block user B', async () => {
    mockFetch.mockImplementation(async () => new Response('ok', { status: 200 }));

    let hit429 = false;

    for (let i = 0; i < 80; i++) {
      const res = (await queryRoute(
        new Request('https://orix.dev/api/git-proxy/github.com/octocat/repo.git/info/refs', {
          headers: { Cookie: 'sb-orixproj-auth-token=user-a' },
        }),
        { requestContext: makeContext() },
      )) as Response;

      if (res.status === 429) {
        hit429 = true;
        break;
      }
    }
    expect(hit429).toBe(true);

    mockGetUser.mockResolvedValueOnce({ data: { user: userB }, error: null });

    const resB = (await queryRoute(
      new Request('https://orix.dev/api/git-proxy/github.com/octocat/repo.git/info/refs', {
        headers: { Cookie: 'sb-orixproj-auth-token=user-b' },
      }),
      { requestContext: makeContext() },
    )) as Response;
    expect(resB.status).toBe(200);
  });

  it('enforces per-user rate limit on /api/web-search even without client IP', async () => {
    mockFetch.mockImplementation(
      async () => new Response('<html><title>Ok</title><body>hi</body></html>', { status: 200 }),
    );

    let hit429 = false;

    for (let i = 0; i < 40; i++) {
      const res = (await queryRoute(
        new Request('https://orix.dev/api/web-search', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://orix.dev',
            Cookie: 'sb-orixproj-auth-token=user-a',
          },
          body: JSON.stringify({ url: 'https://example.com' }),
        }),
        { requestContext: makeContext() },
      )) as Response;

      if (res.status === 429) {
        hit429 = true;
        break;
      }
    }
    expect(hit429).toBe(true);

    mockGetUser.mockResolvedValue({ data: { user: userB }, error: null });

    const resB = (await queryRoute(
      new Request('https://orix.dev/api/web-search', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: 'sb-orixproj-auth-token=user-b',
        },
        body: JSON.stringify({ url: 'https://example.com' }),
      }),
      { requestContext: makeContext() },
    )) as Response;
    expect(resB.status).toBe(200);
  });
});
