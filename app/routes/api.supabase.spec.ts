import type { User } from '@supabase/supabase-js';
import { createStaticHandler, RouterContextProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { action, loader } from './api.supabase';
import { createSupabaseCookieAdapter } from '~/lib/.server/supabase/cookies';
import * as serverModule from '~/lib/.server/supabase/server';
import routes from '~/routes';

const route = routes.find(({ file }) => file === 'routes/api.supabase.ts');

if (!route?.path) {
  throw new Error('The Supabase API must be registered in the route manifest');
}

const { queryRoute } = createStaticHandler([{ path: route.path, loader, action }]);
const upstream = vi.fn<typeof fetch>();
const mockGetUser = vi.fn();

const verifiedUser: User = {
  id: 'usr_supabase_test_1',
  app_metadata: {},
  user_metadata: {},
  aud: 'authenticated',
  created_at: '2026-11-25T00:00:00.000Z',
  email: 'supabase@orix.studio',
  email_confirmed_at: '2026-11-25T00:00:00.000Z',
};

function requestSupabase(init?: RequestInit, workerToken?: string) {
  const headers = new Headers(init?.headers);

  if (init?.method && init.method !== 'GET' && !headers.has('Origin')) {
    headers.set('Origin', 'http://localhost');
  }

  const request = new Request('http://localhost/api/supabase', { ...init, headers });

  const requestContext = Object.assign(new RouterContextProvider(), {
    clientAddress: '127.0.0.1',
    cloudflare: {
      env: {
        SUPABASE_URL: 'https://orixproj.supabase.co',
        SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.anon-test-key-value',
        VITE_SUPABASE_ACCESS_TOKEN: workerToken,
      },
    },
  });

  return queryRoute(request, { requestContext });
}

beforeEach(() => {
  vi.stubEnv('VITE_SUPABASE_ACCESS_TOKEN', '');
  vi.stubGlobal('fetch', upstream);
  upstream.mockReset();
  mockGetUser.mockReset();
  mockGetUser.mockResolvedValue({ data: { user: verifiedUser }, error: null });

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
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('Supabase API route', () => {
  it('rejects unauthenticated requests with 401 before calling upstream Supabase API', async () => {
    mockGetUser.mockResolvedValueOnce({ data: { user: null }, error: { message: 'Missing session', status: 400 } });

    const response = await requestSupabase(undefined, 'worker-token');

    expect(response.status).toBe(401);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('ignores server env tokens and returns 401 when caller provides no token', async () => {
    vi.stubEnv('VITE_SUPABASE_ACCESS_TOKEN', 'process-token');

    const response = await requestSupabase(undefined, 'worker-token');

    expect(response.status).toBe(401);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('validates caller cookie or Authorization Bearer token and returns 204 without project data', async () => {
    vi.stubEnv('VITE_SUPABASE_ACCESS_TOKEN', 'process-token');

    const cookie = encodeURIComponent(JSON.stringify({ SUPABASE_API_KEY: 'cookie-token' }));
    upstream.mockImplementation(async () => Response.json([{ id: 'private-project' }]));

    const cookieRes = await requestSupabase({ headers: { Cookie: `apiKeys=${cookie}` } }, 'worker-token');
    expect(cookieRes.status).toBe(204);
    expect(cookieRes.headers.get('Cache-Control')).toBe('no-store');
    expect(await cookieRes.text()).toBe('');

    const bearerRes = await requestSupabase({ headers: { Authorization: 'Bearer header-token' } }, 'worker-token');
    expect(bearerRes.status).toBe(204);

    expect(upstream.mock.calls.map(([, options]) => new Headers(options?.headers).get('Authorization'))).toEqual([
      'Bearer cookie-token',
      'Bearer header-token',
    ]);
  });

  it('rejects missing and rejected caller credentials', async () => {
    const missing = await requestSupabase();

    expect(missing.status).toBe(401);
    expect(upstream).not.toHaveBeenCalled();

    upstream.mockResolvedValueOnce(new Response('Private upstream response', { status: 403 }));

    const rejected = await requestSupabase({ headers: { Authorization: 'Bearer invalid-caller-token' } });

    expect(rejected.status).toBe(401);
    await expect(rejected.json()).resolves.toEqual({ error: 'Invalid Supabase token' });
  });

  it('keeps upstream error details out of the response', async () => {
    upstream.mockRejectedValueOnce(new Error('Upstream transport error with private details'));

    const response = await requestSupabase({ headers: { Authorization: 'Bearer caller-token' } });

    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toEqual({ error: 'Unable to validate the Supabase token' });
  });

  it('keeps the existing explicit-token POST contract', async () => {
    const project = { id: 'project', created_at: '2026-11-18T00:00:00Z' };
    upstream.mockResolvedValueOnce(Response.json([project]));

    const response = await requestSupabase({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'explicit-token' }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      user: { email: 'Connected', role: 'Admin' },
      stats: { projects: [project], totalProjects: 1 },
    });
    expect(upstream).toHaveBeenCalledExactlyOnceWith(
      'https://api.supabase.com/v1/projects',
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer explicit-token' }) }),
    );
  });
});
