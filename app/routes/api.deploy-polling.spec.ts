import type { User } from '@supabase/supabase-js';
import { createStaticHandler, RouterContextProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as netlifyDeployRoute from './api.netlify-deploy';
import * as vercelDeployRoute from './api.vercel-deploy';
import { createSupabaseCookieAdapter } from '~/lib/.server/supabase/cookies';
import * as serverModule from '~/lib/.server/supabase/server';

const { queryRoute } = createStaticHandler([
  { path: '/api/vercel-deploy', loader: vercelDeployRoute.loader, action: vercelDeployRoute.action },
  { path: '/api/netlify-deploy', action: netlifyDeployRoute.action },
]);

const mockFetch = vi.fn<typeof fetch>();
const mockGetUser = vi.fn();

const userA: User = {
  id: 'usr_deploy_1',
  app_metadata: {},
  user_metadata: {},
  aud: 'authenticated',
  created_at: '2026-12-01T00:00:00.000Z',
  email: 'deploy@orix.studio',
  email_confirmed_at: '2026-12-01T00:00:00.000Z',
};

function makeContext() {
  return Object.assign(new RouterContextProvider(), {
    clientAddress: '127.0.0.1',
    cloudflare: {
      env: {
        SUPABASE_URL: 'https://orixproj.supabase.co',
        SUPABASE_ANON_KEY: 'anon-test-key',
      },
    },
  });
}

describe('Deploy timeout caps & header/POST status endpoint (Fix F / Override 3)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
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
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('rejects token passed in GET /api/vercel-deploy query string', async () => {
    const res = (await queryRoute(
      new Request('https://orix.dev/api/vercel-deploy?projectId=prj_1&token=secret-url-token', {
        headers: { Cookie: 'sb-orixproj-auth-token=user-a' },
      }),
      { requestContext: makeContext() },
    )) as Response;

    expect([400, 401]).toContain(res.status);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('supports Vercel status lookup via Authorization header or POST body without putting token in query string', async () => {
    mockFetch
      .mockResolvedValueOnce(Response.json({ id: 'prj_1', name: 'my-app' }))
      .mockResolvedValueOnce(
        Response.json({ deployments: [{ id: 'dpl_1', state: 'READY', url: 'my-app.vercel.app' }] }),
      );

    const getRes = (await queryRoute(
      new Request('https://orix.dev/api/vercel-deploy?projectId=prj_1', {
        headers: {
          Cookie: 'sb-orixproj-auth-token=user-a',
          Authorization: 'Bearer vercel-header-token',
        },
      }),
      { requestContext: makeContext() },
    )) as Response;

    expect(getRes.status).toBe(200);
    await expect(getRes.json()).resolves.toMatchObject({
      status: 'ready',
      deploymentId: 'dpl_1',
      projectId: 'prj_1',
    });
    expect(mockFetch).toHaveBeenCalledWith(
      'https://api.vercel.com/v9/projects/prj_1',
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer vercel-header-token' }) }),
    );
  });

  it('caps /api/vercel-deploy wait at ~25s and returns status: pending instead of timing out with 500', async () => {
    mockFetch.mockImplementation(async (url: RequestInfo | URL) => {
      const urlStr = String(url);

      if (urlStr.includes('/v9/projects') && !urlStr.includes('deployments')) {
        return Response.json({ id: 'prj_1', name: 'my-app' });
      }

      if (urlStr.endsWith('/v13/deployments')) {
        return Response.json({ id: 'dpl_1' });
      }

      return Response.json({ id: 'dpl_1', readyState: 'BUILDING', url: 'my-app-preview.vercel.app' });
    });

    const promise = queryRoute(
      new Request('https://orix.dev/api/vercel-deploy', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: 'sb-orixproj-auth-token=user-a',
        },
        body: JSON.stringify({
          projectId: 'prj_1',
          files: { 'index.html': '<h1>Hi</h1>' },
          token: 'vrc-user-token',
          chatId: 'chat-1',
        }),
      }),
      { requestContext: makeContext() },
    ) as Promise<Response>;

    await vi.advanceTimersByTimeAsync(26_000);

    const res = await promise;

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      status: 'pending',
      deploymentId: 'dpl_1',
      projectId: 'prj_1',
    });
  });

  it('caps /api/netlify-deploy wait at ~25s and returns deploy/site shape with status: pending', async () => {
    mockFetch.mockImplementation(async (url: RequestInfo | URL) => {
      const urlStr = String(url);

      if (urlStr.includes('/api/v1/sites/site_1/deploys/dep_1')) {
        return Response.json({ id: 'dep_1', state: 'uploading' });
      }

      if (urlStr.includes('/api/v1/sites/site_1/deploys')) {
        return Response.json({ id: 'dep_1', state: 'new' });
      }

      return Response.json({ id: 'site_1', name: 'my-site', url: 'https://my-site.netlify.app' });
    });

    const promise = queryRoute(
      new Request('https://orix.dev/api/netlify-deploy', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: 'sb-orixproj-auth-token=user-a',
        },
        body: JSON.stringify({
          siteId: 'site_1',
          files: { 'index.html': '<h1>Hi</h1>' },
          token: 'ntl-user-token',
          chatId: 'chat-1',
        }),
      }),
      { requestContext: makeContext() },
    ) as Promise<Response>;

    await vi.advanceTimersByTimeAsync(26_000);

    const res = await promise;

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      status: 'pending',
      deploy: { id: 'dep_1' },
      site: { id: 'site_1' },
    });
  });
});
