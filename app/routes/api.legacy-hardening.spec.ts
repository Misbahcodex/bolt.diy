import type { User } from '@supabase/supabase-js';
import { createStaticHandler, RouterContextProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as chatRoute from './api.chat';
import * as enhancerRoute from './api.enhancer';
import * as githubBranchesRoute from './api.github-branches';
import * as githubStatsRoute from './api.github-stats';
import * as githubTemplateRoute from './api.github-template';
import * as githubUserRoute from './api.github-user';
import * as gitlabBranchesRoute from './api.gitlab-branches';
import * as gitlabProjectsRoute from './api.gitlab-projects';
import * as llmCallRoute from './api.llmcall';
import * as modelsRoute from './api.models';
import * as netlifyDeployRoute from './api.netlify-deploy';
import * as netlifyUserRoute from './api.netlify-user';
import * as supabaseRoute from './api.supabase';
import * as supabaseQueryRoute from './api.supabase.query';
import * as supabaseVariablesRoute from './api.supabase.variables';
import * as vercelDeployRoute from './api.vercel-deploy';
import * as vercelUserRoute from './api.vercel-user';
import * as adminModule from '~/lib/.server/supabase/admin';
import { createSupabaseCookieAdapter } from '~/lib/.server/supabase/cookies';
import * as serverModule from '~/lib/.server/supabase/server';

const { queryRoute } = createStaticHandler([
  { path: '/api/github-branches', loader: githubBranchesRoute.loader, action: githubBranchesRoute.action },
  { path: '/api/github-stats', loader: githubStatsRoute.loader },
  { path: '/api/github-template', loader: githubTemplateRoute.loader },
  { path: '/api/github-user', loader: githubUserRoute.loader, action: githubUserRoute.action },
  { path: '/api/gitlab-branches', action: gitlabBranchesRoute.action },
  { path: '/api/gitlab-projects', action: gitlabProjectsRoute.action },
  { path: '/api/netlify-deploy', action: netlifyDeployRoute.action },
  { path: '/api/netlify-user', loader: netlifyUserRoute.loader, action: netlifyUserRoute.action },
  { path: '/api/supabase', loader: supabaseRoute.loader, action: supabaseRoute.action },
  { path: '/api/supabase/query', action: supabaseQueryRoute.action },
  { path: '/api/supabase/variables', action: supabaseVariablesRoute.action },
  { path: '/api/vercel-deploy', loader: vercelDeployRoute.loader, action: vercelDeployRoute.action },
  { path: '/api/vercel-user', loader: vercelUserRoute.loader, action: vercelUserRoute.action },
  { path: '/api/models', loader: modelsRoute.loader },
  { path: '/api/llmcall', action: llmCallRoute.action },
  { path: '/api/enhancer', action: enhancerRoute.action },
  { path: '/api/chat', action: chatRoute.action },
]);

const mockFetch = vi.fn<typeof fetch>();
const mockGetUser = vi.fn();

const verifiedUser: User = {
  id: 'usr_legacy_sec_1',
  app_metadata: {},
  user_metadata: {},
  aud: 'authenticated',
  created_at: '2026-12-01T00:00:00.000Z',
  email: 'sec@orix.studio',
  email_confirmed_at: '2026-12-01T00:00:00.000Z',
};

function makeContext(envOverrides: Record<string, string | undefined> = {}) {
  return Object.assign(new RouterContextProvider(), {
    clientAddress: '127.0.0.1',
    cloudflare: {
      env: {
        SUPABASE_URL: 'https://orixproj.supabase.co',
        SUPABASE_ANON_KEY: 'anon-test-key',
        GITHUB_TOKEN: 'server-gh-token',
        GITHUB_ACCESS_TOKEN: 'server-gh-access',
        NETLIFY_TOKEN: 'server-netlify-token',
        VITE_GITHUB_ACCESS_TOKEN: 'server-vite-gh',
        VITE_NETLIFY_ACCESS_TOKEN: 'server-vite-netlify',
        VITE_VERCEL_ACCESS_TOKEN: 'server-vite-vercel',
        VITE_SUPABASE_ACCESS_TOKEN: 'server-vite-supa',
        ...envOverrides,
      },
    },
  });
}

describe('legacy route hardening (Fix A, D, F)', () => {
  beforeEach(() => {
    vi.stubEnv('GITHUB_TOKEN', 'proc-gh');
    vi.stubEnv('GITHUB_ACCESS_TOKEN', 'proc-gh-access');
    vi.stubEnv('NETLIFY_TOKEN', 'proc-netlify');
    vi.stubEnv('VITE_GITHUB_ACCESS_TOKEN', 'proc-vite-gh');
    vi.stubEnv('VITE_NETLIFY_ACCESS_TOKEN', 'proc-vite-netlify');
    vi.stubEnv('VITE_VERCEL_ACCESS_TOKEN', 'proc-vite-vercel');
    vi.stubEnv('VITE_SUPABASE_ACCESS_TOKEN', 'proc-vite-supa');
    vi.stubEnv('VITE_ORIX_AI_MODE', '');
    vi.stubGlobal('fetch', mockFetch);
    mockFetch.mockReset();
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

    vi.spyOn(adminModule, 'createServiceRoleSupabaseClient').mockImplementation(() => {
      return {
        from: () => ({
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { id: 'acc_usr_legacy_sec_1', balance: 100, reserved_balance: 0, plan_tier: 'free' },
                error: null,
              }),
            }),
          }),
        }),
        rpc: async () => ({ data: [{ reservation_id: 'res_1', remaining_balance: 98 }], error: null }),
      } as never;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('never falls back to server env tokens on user-facing proxy routes and returns 401 on get_token without caller token', async () => {
    const authHeaders = { Cookie: 'sb-orixproj-auth-token=user-a', Origin: 'https://orix.dev' };

    const ghUserGet = (await queryRoute(new Request('https://orix.dev/api/github-user', { headers: authHeaders }), {
      requestContext: makeContext(),
    })) as Response;
    expect(ghUserGet.status).toBe(401);

    const ghGetToken = (await queryRoute(
      new Request('https://orix.dev/api/github-user', {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'get_token' }),
      }),
      { requestContext: makeContext() },
    )) as Response;
    expect(ghGetToken.status).toBe(401);

    const ghTokenBody = (await ghGetToken.json()) as { token?: string };
    expect(ghTokenBody.token).toBeUndefined();

    const ghBranchesGet = (await queryRoute(
      new Request('https://orix.dev/api/github-branches?owner=octo&repo=hello', { headers: authHeaders }),
      { requestContext: makeContext() },
    )) as Response;
    expect(ghBranchesGet.status).toBe(401);

    const ghStatsGet = (await queryRoute(new Request('https://orix.dev/api/github-stats', { headers: authHeaders }), {
      requestContext: makeContext(),
    })) as Response;
    expect(ghStatsGet.status).toBe(401);

    const netlifyGet = (await queryRoute(new Request('https://orix.dev/api/netlify-user', { headers: authHeaders }), {
      requestContext: makeContext(),
    })) as Response;
    expect(netlifyGet.status).toBe(401);

    const vercelGet = (await queryRoute(new Request('https://orix.dev/api/vercel-user', { headers: authHeaders }), {
      requestContext: makeContext(),
    })) as Response;
    expect(vercelGet.status).toBe(401);

    const supaGet = (await queryRoute(new Request('https://orix.dev/api/supabase', { headers: authHeaders }), {
      requestContext: makeContext(),
    })) as Response;
    expect(supaGet.status).toBe(401);

    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('rejects malformed/invalid bodies cleanly with 400 across hardened proxy routes', async () => {
    const authHeaders = {
      Cookie: 'sb-orixproj-auth-token=user-a',
      Origin: 'https://orix.dev',
      'Content-Type': 'application/json',
    };

    const routesAndPayloads: Array<[string, string]> = [
      ['/api/gitlab-projects', JSON.stringify({ token: 't', gitlabUrl: 'http://127.0.0.1:8080' })],
      ['/api/gitlab-branches', JSON.stringify({ token: 't', projectId: '../secret', gitlabUrl: 'https://gitlab.com' })],
      ['/api/supabase/variables', JSON.stringify({ projectId: '../bad', token: 't' })],
      ['/api/supabase/query', '{bad-json'],
      ['/api/netlify-deploy', JSON.stringify({ files: 'not-an-object', token: 't', chatId: 'c1' })],
      ['/api/vercel-deploy', JSON.stringify({ files: 'not-an-object', token: 't', chatId: 'c1' })],
    ];

    for (const [path, payload] of routesAndPayloads) {
      const res = (await queryRoute(
        new Request(`https://orix.dev${path}`, {
          method: 'POST',
          headers: authHeaders,
          body: payload,
        }),
        { requestContext: makeContext() },
      )) as Response;
      expect(res.status, `expected 400 for invalid input on ${path}`).toBe(400);
    }
  });

  it('encodes GitHub owner/repo path segments on /api/github-branches', async () => {
    mockFetch.mockResolvedValueOnce(Response.json({ default_branch: 'main' })).mockResolvedValueOnce(Response.json([]));

    const res = (await queryRoute(
      new Request('https://orix.dev/api/github-branches', {
        method: 'POST',
        headers: {
          Cookie: 'sb-orixproj-auth-token=user-a',
          Origin: 'https://orix.dev',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ owner: 'a/b', repo: 'c?d=1', token: 'user-gh-pat' }),
      }),
      { requestContext: makeContext() },
    )) as Response;

    expect(res.status).toBe(200);
    expect(mockFetch.mock.calls[0]?.[0]).toBe('https://api.github.com/repos/a%2Fb/c%3Fd%3D1');
  });

  it('rejects private/SSRF BYOK baseUrl on /api/models, /api/llmcall, /api/enhancer, and /api/chat', async () => {
    const badProviderCookie = encodeURIComponent(
      JSON.stringify({ OpenAILike: { enabled: true, baseUrl: 'http://127.0.0.1:8080/v1' } }),
    );

    const badKeysCookie = encodeURIComponent(JSON.stringify({ OpenAILike: 'user-byok-key' }));

    const headers = {
      Cookie: `sb-orixproj-auth-token=user-a; providers=${badProviderCookie}; apiKeys=${badKeysCookie}`,
      Origin: 'https://orix.dev',
      'Content-Type': 'application/json',
    };

    const byokCtx = makeContext({ ORIX_AI_MODE: 'byok', VITE_ORIX_AI_MODE: 'byok' });
    vi.stubEnv('ORIX_AI_MODE', 'byok');
    vi.stubEnv('VITE_ORIX_AI_MODE', 'byok');

    const modelsRes = (await queryRoute(new Request('https://orix.dev/api/models?providers=OpenAILike', { headers }), {
      requestContext: byokCtx,
    })) as Response;
    expect(modelsRes.status).toBe(400);

    const enhancerRes = (await queryRoute(
      new Request('https://orix.dev/api/enhancer', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          message: 'make a todo app',
          model: 'custom-model',
          provider: { name: 'OpenAILike' },
        }),
      }),
      { requestContext: byokCtx },
    )) as Response;
    expect(enhancerRes.status).toBe(400);

    const llmCallRes = (await queryRoute(
      new Request('https://orix.dev/api/llmcall', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          system: 'sys',
          message: 'hi',
          model: 'custom-model',
          provider: { name: 'OpenAILike' },
        }),
      }),
      { requestContext: byokCtx },
    )) as Response;
    expect(llmCallRes.status).toBe(400);

    const chatRes = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
        }),
      }),
      { requestContext: byokCtx },
    )) as Response;
    expect(chatRes.status).toBe(400);

    // In managed mode, user-supplied providerSettings baseUrl is ignored and managed model discovery returns empty BYOK providers
    vi.stubEnv('ORIX_AI_MODE', 'managed');
    vi.stubEnv('VITE_ORIX_AI_MODE', 'managed');

    const managedModelsRes = (await queryRoute(
      new Request('https://orix.dev/api/models?providers=OpenAILike', { headers }),
      { requestContext: makeContext({ ORIX_AI_MODE: 'managed', VITE_ORIX_AI_MODE: 'managed' }) },
    )) as Response;
    expect(managedModelsRes.status).toBe(200);
    await expect(managedModelsRes.json()).resolves.toMatchObject({ managed: true, providers: [] });
  });
});
