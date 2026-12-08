import type { User } from '@supabase/supabase-js';
import { createStaticHandler, RouterContextProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as adminModule from '~/lib/.server/supabase/admin';
import { createSupabaseCookieAdapter } from '~/lib/.server/supabase/cookies';
import * as serverModule from '~/lib/.server/supabase/server';
import * as notFoundRoute from './$';
import * as profileApiRoute from './api.profile';
import * as bugReportPageRoute from './support.bug-report';
import routes from '~/routes';

const mockUser: User = {
  id: 'usr_profile_1111-2222-3333-444455556666',
  app_metadata: {},
  user_metadata: { full_name: 'Ada Lovelace' },
  aud: 'authenticated',
  created_at: '2026-12-01T00:00:00.000Z',
  email: 'ada@orix.studio',
  email_confirmed_at: '2026-12-01T00:02:00.000Z',
};

function createTestContext() {
  return Object.assign(new RouterContextProvider(), {
    clientAddress: '127.0.0.1',
    cloudflare: {
      env: {
        SUPABASE_URL: 'https://orixproj.supabase.co',
        SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.anon-test-key',
        SUPABASE_SERVICE_ROLE_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.service-role-test-key',
      },
    },
  });
}

describe('Phase 6 SaaS routes, 404 catch-all, and /api/profile persistence', () => {
  let authed = true;

  beforeEach(() => {
    authed = true;
    vi.spyOn(serverModule, 'createServerSupabaseClient').mockImplementation((request: Request) => {
      const cookieAdapter = createSupabaseCookieAdapter(request);
      return {
        supabase: {
          auth: {
            getUser: async () =>
              authed
                ? { data: { user: mockUser }, error: null }
                : { data: { user: null }, error: { message: 'Missing', status: 401 } },
          },
        } as never,
        headers: cookieAdapter.headers,
        cookieAdapter,
      };
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('registers /privacy, /terms, /docs, /support, /support/bug-report, /api/profile, and * catch-all', () => {
    const paths = routes.map((r) => r.path);
    expect(paths).toContain('/privacy');
    expect(paths).toContain('/terms');
    expect(paths).toContain('/docs');
    expect(paths).toContain('/support');
    expect(paths).toContain('/support/bug-report');
    expect(paths).toContain('/api/profile');
    expect(paths).toContain('*');
  });

  it('returns 404 on unmatched routes and loads support bug report auth state', async () => {
    const { queryRoute } = createStaticHandler([
      { path: '/support/bug-report', loader: bugReportPageRoute.loader },
      { path: '*', loader: notFoundRoute.loader },
    ]);

    const notFoundRes = (await queryRoute(new Request('https://orix.dev/unknown-missing-route'), {
      requestContext: createTestContext(),
    })) as Response;
    expect(notFoundRes.status).toBe(404);

    authed = false;
    const bugAnonRes = (await queryRoute(new Request('https://orix.dev/support/bug-report'), {
      requestContext: createTestContext(),
    })) as Response;
    expect(bugAnonRes.status).toBe(200);
    await expect(bugAnonRes.json()).resolves.toMatchObject({ authenticated: false });
  });

  it('reads and updates authenticated public.profiles cleanly and rejects unsafe avatars & unauth callers', async () => {
    let savedRow = {
      id: mockUser.id,
      email: mockUser.email,
      full_name: 'Ada Lovelace',
      avatar_url: '/avatars/default-avatar.svg',
      country: 'GB',
      plan_tier: 'free',
      updated_at: '2026-12-02T00:00:00.000Z',
    };

    vi.spyOn(adminModule, 'createServiceRoleSupabaseClient').mockReturnValue({
      from: (table: string) => {
        if (table !== 'profiles') {
          throw new Error(`Unexpected table: ${table}`);
        }
        return {
          select: () => ({
            eq: (_col: string, id: string) => ({
              maybeSingle: async () => ({ data: id === mockUser.id ? savedRow : null, error: null }),
            }),
          }),
          update: (patch: Record<string, unknown>) => ({
            eq: (_col: string, id: string) => ({
              select: () => ({
                maybeSingle: async () => {
                  if (id !== mockUser.id) return { data: null, error: null };
                  savedRow = { ...savedRow, ...patch };
                  return { data: savedRow, error: null };
                },
              }),
            }),
          }),
        };
      },
    } as never);

    const { queryRoute } = createStaticHandler([
      { path: '/api/profile', loader: profileApiRoute.loader, action: profileApiRoute.action },
    ]);

    const getRes = (await queryRoute(new Request('https://orix.dev/api/profile'), {
      requestContext: createTestContext(),
    })) as Response;
    expect(getRes.status).toBe(200);
    await expect(getRes.json()).resolves.toMatchObject({
      configured: true,
      profile: { fullName: 'Ada Lovelace', country: 'GB', planTier: 'free' },
    });

    const patchRes = (await queryRoute(
      new Request('https://orix.dev/api/profile', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          'Sec-Fetch-Site': 'same-origin',
        },
        body: JSON.stringify({
          fullName: 'Ada King',
          country: 'us',
          avatarUrl: '/avatars/female-avatar.svg',
        }),
      }),
      { requestContext: createTestContext() },
    )) as Response;
    expect(patchRes.status).toBe(200);
    await expect(patchRes.json()).resolves.toMatchObject({
      configured: true,
      profile: { fullName: 'Ada King', country: 'US', avatarUrl: '/avatars/female-avatar.svg' },
    });

    // Reject javascript: XSS avatar URI
    const badAvatarRes = (await queryRoute(
      new Request('https://orix.dev/api/profile', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          'Sec-Fetch-Site': 'same-origin',
        },
        body: JSON.stringify({ avatarUrl: 'javascript:alert(1)' }),
      }),
      { requestContext: createTestContext() },
    )) as Response;
    expect(badAvatarRes.status).toBe(400);

    // Unauthenticated rejected with 401
    authed = false;
    const unauthRes = (await queryRoute(new Request('https://orix.dev/api/profile'), {
      requestContext: createTestContext(),
    })) as Response;
    expect(unauthRes.status).toBe(401);
  });
});
