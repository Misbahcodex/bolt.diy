import type { User } from '@supabase/supabase-js';
import { createStaticHandler, RouterContextProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as indexRoute from './_index';
import * as accountRoute from './account';
import * as authSessionRoute from './api.auth.session';
import * as bugReportRoute from './api.bug-report';
import * as chatRoute from './api.chat';
import * as checkEnvKeyRoute from './api.check-env-key';
import * as configuredProvidersRoute from './api.configured-providers';
import * as enhancerRoute from './api.enhancer';
import * as exportApiKeysRoute from './api.export-api-keys';
import * as gitInfoRoute from './api.git-info';
import * as gitProxyRoute from './api.git-proxy.$';
import * as githubBranchesRoute from './api.github-branches';
import * as githubStatsRoute from './api.github-stats';
import * as githubTemplateRoute from './api.github-template';
import * as githubUserRoute from './api.github-user';
import * as gitlabBranchesRoute from './api.gitlab-branches';
import * as gitlabProjectsRoute from './api.gitlab-projects';
import * as healthRoute from './api.health';
import * as llmCallRoute from './api.llmcall';
import * as mcpCheckRoute from './api.mcp-check';
import * as mcpUpdateConfigRoute from './api.mcp-update-config';
import * as modelsRoute from './api.models';
import * as netlifyDeployRoute from './api.netlify-deploy';
import * as netlifyUserRoute from './api.netlify-user';
import * as supabaseRoute from './api.supabase';
import * as supabaseQueryRoute from './api.supabase.query';
import * as supabaseVariablesRoute from './api.supabase.variables';
import * as systemDiagnosticsRoute from './api.system.diagnostics';
import * as systemDiskInfoRoute from './api.system.disk-info';
import * as systemGitInfoRoute from './api.system.git-info';
import * as updateRoute from './api.update';
import * as vercelDeployRoute from './api.vercel-deploy';
import * as vercelUserRoute from './api.vercel-user';
import * as webSearchRoute from './api.web-search';
import * as chatIdRoute from './chat.$id';
import * as gitRoute from './git';
import * as starterRoute from './starter';
import * as webcontainerConnectRoute from './webcontainer.connect.$id';
import * as webcontainerPreviewRoute from './webcontainer.preview.$id';
import * as streamTextModule from '~/lib/.server/llm/stream-text';
import * as adminModule from '~/lib/.server/supabase/admin';
import { createSupabaseCookieAdapter, readSetCookieHeaders } from '~/lib/.server/supabase/cookies';
import * as serverModule from '~/lib/.server/supabase/server';

const mockGetUser = vi.fn();
const mockFetch = vi.fn<typeof fetch>();

const userA: User = {
  id: 'usr_aaaa1111-1111-4111-8111-111111111111',
  app_metadata: {},
  user_metadata: { full_name: 'Alice Builder' },
  aud: 'authenticated',
  created_at: '2026-11-25T00:00:00.000Z',
  email: 'alice@orix.studio',
  email_confirmed_at: '2026-11-25T00:05:00.000Z',
};

const userB: User = {
  id: 'usr_bbbb2222-2222-4222-8222-222222222222',
  app_metadata: {},
  user_metadata: { full_name: 'Bob Reviewer' },
  aud: 'authenticated',
  created_at: '2026-11-25T00:00:00.000Z',
  email: 'bob@orix.studio',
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

async function cookieSessionResolver(
  token: string | undefined,
  cookieAdapter: ReturnType<typeof createSupabaseCookieAdapter>,
) {
  if (token === 'jwt-user-a') {
    return { data: { user: userA }, error: null };
  }

  if (token === 'jwt-user-b') {
    return { data: { user: userB }, error: null };
  }

  const cookies = (await cookieAdapter.cookies.getAll()) ?? [];
  const cookieValue = cookies.find((cookie) => cookie.name === 'sb-orixproj-auth-token')?.value;

  if (cookieValue === 'session-user-a') {
    return { data: { user: userA }, error: null };
  }

  if (cookieValue === 'session-user-b') {
    return { data: { user: userB }, error: null };
  }

  if (cookieValue === 'expired-token') {
    return { data: { user: null }, error: { message: 'JWT expired', status: 401 } };
  }

  return { data: { user: null }, error: { message: 'Auth session missing', status: 400 } };
}

describe('S1-07 workspace & API authorization hardening (mocked Supabase Auth suite)', () => {
  const { queryRoute } = createStaticHandler([
    { path: '/studio', loader: indexRoute.loader },
    { path: '/chat/:id', loader: chatIdRoute.loader },
    { path: '/git', loader: gitRoute.loader },
    { path: '/starter', loader: starterRoute.loader },
    { path: '/account', loader: accountRoute.loader },
    { path: '/webcontainer/connect/:id', loader: webcontainerConnectRoute.loader },
    { path: '/webcontainer/preview/:id', loader: webcontainerPreviewRoute.loader },
    { path: '/api/health', loader: healthRoute.loader },
    { path: '/api/auth/session', loader: authSessionRoute.loader },
    { path: '/api/chat', action: chatRoute.action },
    { path: '/api/llmcall', action: llmCallRoute.action },
    { path: '/api/enhancer', action: enhancerRoute.action },
    { path: '/api/models', loader: modelsRoute.loader },
    { path: '/api/models/:provider', loader: modelsRoute.loader },
    { path: '/api/check-env-key', loader: checkEnvKeyRoute.loader },
    { path: '/api/configured-providers', loader: configuredProvidersRoute.loader },
    { path: '/api/export-api-keys', loader: exportApiKeysRoute.loader },
    { path: '/api/mcp-check', loader: mcpCheckRoute.loader },
    { path: '/api/mcp-update-config', action: mcpUpdateConfigRoute.action },
    { path: '/api/web-search', action: webSearchRoute.action },
    { path: '/api/bug-report', action: bugReportRoute.action },
    { path: '/api/git-info', loader: gitInfoRoute.loader },
    { path: '/api/git-proxy/*', loader: gitProxyRoute.loader, action: gitProxyRoute.action },
    { path: '/api/github-branches', loader: githubBranchesRoute.loader, action: githubBranchesRoute.action },
    { path: '/api/github-stats', loader: githubStatsRoute.loader },
    { path: '/api/github-template', loader: githubTemplateRoute.loader },
    { path: '/api/github-user', loader: githubUserRoute.loader, action: githubUserRoute.action },
    { path: '/api/gitlab-branches', action: gitlabBranchesRoute.action },
    { path: '/api/gitlab-projects', action: gitlabProjectsRoute.action },
    { path: '/api/netlify-deploy', action: netlifyDeployRoute.action },
    { path: '/api/netlify-user', loader: netlifyUserRoute.loader, action: netlifyUserRoute.action },
    { path: '/api/vercel-deploy', loader: vercelDeployRoute.loader, action: vercelDeployRoute.action },
    { path: '/api/vercel-user', loader: vercelUserRoute.loader, action: vercelUserRoute.action },
    { path: '/api/supabase', loader: supabaseRoute.loader, action: supabaseRoute.action },
    { path: '/api/supabase/query', action: supabaseQueryRoute.action },
    { path: '/api/supabase/variables', action: supabaseVariablesRoute.action },
    { path: '/api/system/diagnostics', loader: systemDiagnosticsRoute.loader },
    { path: '/api/system/disk-info', loader: systemDiskInfoRoute.loader, action: systemDiskInfoRoute.action },
    { path: '/api/system/git-info', loader: systemGitInfoRoute.loader },
    { path: '/api/update', action: updateRoute.action },
  ]);

  beforeEach(() => {
    mockGetUser.mockReset();
    mockFetch.mockReset();
    vi.stubEnv('SUPABASE_URL', '');
    vi.stubEnv('SUPABASE_ANON_KEY', '');
    vi.stubEnv('VITE_SUPABASE_URL', '');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', '');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'sb_secret_should_never_leak_to_clients');
    vi.stubGlobal('fetch', mockFetch);

    vi.spyOn(serverModule, 'createServerSupabaseClient').mockImplementation((request: Request, context?: unknown) => {
      const env = (context as { cloudflare?: { env?: Record<string, string | undefined> } })?.cloudflare?.env;

      if (!env?.SUPABASE_URL || !env?.SUPABASE_ANON_KEY) {
        const err = new Error('Missing required Supabase configuration: SUPABASE_URL / VITE_SUPABASE_URL.');
        err.name = 'SupabaseConfigError';
        throw err;
      }

      const cookieAdapter = createSupabaseCookieAdapter(request);
      const mockSupabase = {
        auth: {
          getUser: async (token?: string) => mockGetUser(token, cookieAdapter),
        },
      };

      return {
        supabase: mockSupabase as never,
        headers: cookieAdapter.headers,
        cookieAdapter,
      };
    });

    vi.spyOn(adminModule, 'createServiceRoleSupabaseClient').mockImplementation(() => {
      return {
        from: (table: string) => {
          if (table === 'credit_accounts') {
            return {
              select: () => ({
                eq: (_col: string, uid: string) => ({
                  maybeSingle: async () => ({
                    data: { id: `acc_${uid}`, balance: 100, reserved_balance: 0 },
                    error: null,
                  }),
                }),
              }),
            };
          }
          if (table === 'credit_transactions' || table === 'api_audit_logs') {
            return {
              insert: async () => ({ data: null, error: null }),
              select: () => ({
                eq: () => ({
                  order: () => ({
                    limit: async () => ({ data: [], error: null }),
                  }),
                }),
              }),
            };
          }
          return {};
        },
        rpc: async (fn: string, args: Record<string, unknown>) => ({
          data: {
            status: 'success',
            reservation_id: 'res_auth_spec_1',
            account_id: args.p_account_id ?? 'acc_1',
            user_id: args.p_user_id ?? userA.id,
            amount_reserved: args.p_amount ?? 2.5,
            amount_settled: args.p_actual_usage ?? 0.01,
            amount_refunded: 2.49,
            available_balance: 99.99,
            reserved_balance: 0,
            expires_at: '2026-12-02T01:00:00.000Z',
          },
          error: null,
        }),
      } as never;
    });

    mockGetUser.mockImplementation(cookieSessionResolver);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('redirects unauthenticated users from all workspace routes (/studio, /chat/:id, /git, /starter, /account) and fails closed on missing config', async () => {
    const workspacePaths = ['/studio', '/chat/proj-42?tab=preview', '/git', '/starter', '/account'];

    for (const path of workspacePaths) {
      const unauthRes = (await queryRoute(new Request(`https://orix.dev${path}`), {
        requestContext: createTestContext(true),
      })) as Response;

      expect(unauthRes.status, `expected 302 redirect for ${path}`).toBe(302);
      expect(unauthRes.headers.get('Location')).toBe(`/auth/login?redirectTo=${encodeURIComponent(path)}`);
      expect(unauthRes.headers.get('Cache-Control')).toContain('no-store');

      let unconfiguredRes: Response;

      try {
        unconfiguredRes = (await queryRoute(new Request(`https://orix.dev${path}`), {
          requestContext: createTestContext(false),
        })) as Response;
      } catch (thrown) {
        expect(thrown).toBeInstanceOf(Response);
        unconfiguredRes = thrown as Response;
      }

      expect(unconfiguredRes.status, `expected fail-closed 503 for unconfigured ${path}`).toBe(503);
    }
  });

  it('clears expired session cookies and redirects workspace routes to /auth/login', async () => {
    for (const path of ['/studio', '/chat/proj-42', '/git', '/starter']) {
      const res = (await queryRoute(
        new Request(`https://orix.dev${path}`, {
          headers: { Cookie: 'sb-orixproj-auth-token=expired-token' },
        }),
        { requestContext: createTestContext(true) },
      )) as Response;

      expect(res.status).toBe(302);
      expect(res.headers.get('Location')).toBe(`/auth/login?redirectTo=${encodeURIComponent(path)}`);
      expect(readSetCookieHeaders(res.headers)[0]).toContain('Max-Age=0');
    }
  });

  it('allows authenticated users to access workspace routes while keeping IndexedDB chat ID loader payload intact', async () => {
    const routesToCheck: Array<{ path: string; expected: Record<string, unknown> }> = [
      { path: '/studio', expected: { user: { id: userA.id, email: 'alice@orix.studio' } } },
      { path: '/chat/proj-42', expected: { id: 'proj-42', user: { id: userA.id, email: 'alice@orix.studio' } } },
      { path: '/git', expected: { user: { id: userA.id, email: 'alice@orix.studio' } } },
      { path: '/starter', expected: { user: { id: userA.id, email: 'alice@orix.studio' } } },
      { path: '/account', expected: { user: { id: userA.id, email: 'alice@orix.studio' } } },
    ];

    for (const entry of routesToCheck) {
      const res = (await queryRoute(
        new Request(`https://orix.dev${entry.path}`, {
          headers: { Cookie: 'sb-orixproj-auth-token=session-user-a' },
        }),
        { requestContext: createTestContext(true) },
      )) as Response;

      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toBe('private, no-store');
      await expect(res.json()).resolves.toMatchObject(entry.expected);
    }
  });

  it('rejects unauthenticated and expired requests to /api/chat, /api/llmcall, and /api/enhancer with 401 before invoking LLMs', async () => {
    const streamSpy = vi.spyOn(streamTextModule, 'streamText');

    const chatBody = JSON.stringify({
      userId: userA.id,
      messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: '[Model: gpt-4o]\n\n[Provider: OpenAI]\n\nhi' }] }],
    });

    const llmCallBody = JSON.stringify({
      userId: userA.id,
      message: 'Say hi',
      model: 'gpt-4o',
      provider: { name: 'OpenAI' },
    });

    const enhancerBody = JSON.stringify({
      userId: userA.id,
      message: 'Improve prompt',
      model: 'gpt-4o',
      provider: { name: 'OpenAI' },
    });

    for (const [path, body] of [
      ['/api/chat', chatBody],
      ['/api/llmcall', llmCallBody],
      ['/api/enhancer', enhancerBody],
    ] as const) {
      const unauth = (await queryRoute(
        new Request(`https://orix.dev${path}?userId=${userB.id}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://orix.dev',
            'x-user-id': userB.id,
          },
          body,
        }),
        { requestContext: createTestContext(true) },
      )) as Response;

      expect(unauth.status, `unauthenticated ${path}`).toBe(401);
      await expect(unauth.json()).resolves.toMatchObject({ code: 'AUTH_REQUIRED' });

      const expired = (await queryRoute(
        new Request(`https://orix.dev${path}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://orix.dev',
            Cookie: 'sb-orixproj-auth-token=expired-token',
          },
          body,
        }),
        { requestContext: createTestContext(true) },
      )) as Response;

      expect(expired.status, `expired ${path}`).toBe(401);
      expect(readSetCookieHeaders(expired.headers)[0]).toContain('Max-Age=0');
    }

    expect(streamSpy).not.toHaveBeenCalled();
  });

  it('preserves SSE streaming, abortSignal propagation, and cookie refresh headers on authenticated /api/chat and /api/llmcall', async () => {
    let observedAbortSignal: AbortSignal | undefined;

    vi.spyOn(streamTextModule, 'streamText').mockImplementation(async (props) => {
      observedAbortSignal = props.options?.abortSignal;

      const fullStream = new ReadableStream({
        start(controller) {
          controller.enqueue({ type: 'start-step', request: {}, warnings: [] });
          controller.enqueue({ type: 'text-start', id: 'txt-1' });
          controller.enqueue({ type: 'text-delta', id: 'txt-1', text: 'Hello authenticated builder!' });
          controller.enqueue({ type: 'text-end', id: 'txt-1' });
          controller.enqueue({
            type: 'finish-step',
            finishReason: 'stop',
            usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
          });
          controller.enqueue({
            type: 'finish',
            finishReason: 'stop',
            totalUsage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
          });
          controller.close();
        },
      });

      const textStream = new ReadableStream<string>({
        start(controller) {
          controller.enqueue('stream-chunk');
          controller.close();
        },
      });

      return {
        fullStream,
        stream: fullStream,
        textStream,
      } as never;
    });

    const controller = new AbortController();
    const chatRes = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          'Sec-Fetch-Site': 'same-origin',
          Cookie: 'sb-orixproj-auth-token=session-user-a',
        },
        body: JSON.stringify({
          userId: userB.id, // Attempted userId spoofing must have no effect on verified identity
          agentMode: false,
          chatMode: 'discuss',
          messages: [
            {
              id: 'm1',
              role: 'user',
              parts: [{ type: 'text', text: '[Model: gpt-4o]\n\n[Provider: OpenAI]\n\nBuild hello app' }],
            },
          ],
        }),
      }),
      { requestContext: createTestContext(true) },
    )) as Response;

    expect(chatRes.status).toBe(200);
    expect(chatRes.headers.get('Content-Type')).toContain('text/event-stream');
    expect(chatRes.headers.get('x-vercel-ai-ui-message-stream')).toBe('v1');

    const sseBody = await chatRes.text();
    expect(sseBody).toContain('Hello authenticated builder!');
    expect(observedAbortSignal).toBeDefined();
    expect(observedAbortSignal?.aborted).toBe(false);
    controller.abort();
    expect(observedAbortSignal?.aborted).toBe(true);

    const llmStreamRes = (await queryRoute(
      new Request('https://orix.dev/api/llmcall', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: 'sb-orixproj-auth-token=session-user-a',
        },
        body: JSON.stringify({
          message: 'Summarize',
          model: 'gpt-4o',
          provider: { name: 'OpenAI' },
          streamOutput: true,
        }),
      }),
      { requestContext: createTestContext(true) },
    )) as Response;

    expect(llmStreamRes.status).toBe(200);
    expect(llmStreamRes.headers.get('Content-Type')).toContain('text/plain');
    await expect(llmStreamRes.text()).resolves.toBe('stream-chunk');
  });

  it('isolates two concurrent users (User A vs User B) and ignores spoofed userId payloads across routes', async () => {
    const [sessionA, sessionB, workspaceA, workspaceB] = (await Promise.all([
      queryRoute(
        new Request(`https://orix.dev/api/auth/session?userId=${userB.id}`, {
          headers: { Cookie: 'sb-orixproj-auth-token=session-user-a', 'x-user-id': userB.id },
        }),
        { requestContext: createTestContext(true) },
      ),
      queryRoute(
        new Request(`https://orix.dev/api/auth/session?userId=${userA.id}`, {
          headers: { Cookie: 'sb-orixproj-auth-token=session-user-b', 'x-user-id': userA.id },
        }),
        { requestContext: createTestContext(true) },
      ),
      queryRoute(
        new Request('https://orix.dev/chat/chat-of-a', {
          headers: { Cookie: 'sb-orixproj-auth-token=session-user-a' },
        }),
        { requestContext: createTestContext(true) },
      ),
      queryRoute(
        new Request('https://orix.dev/chat/chat-of-b', {
          headers: { Cookie: 'sb-orixproj-auth-token=session-user-b' },
        }),
        { requestContext: createTestContext(true) },
      ),
    ])) as [Response, Response, Response, Response];

    await expect(sessionA.json()).resolves.toMatchObject({ user: { id: userA.id, email: 'alice@orix.studio' } });
    await expect(sessionB.json()).resolves.toMatchObject({ user: { id: userB.id, email: 'bob@orix.studio' } });
    await expect(workspaceA.json()).resolves.toMatchObject({ id: 'chat-of-a', user: { id: userA.id } });
    await expect(workspaceB.json()).resolves.toMatchObject({ id: 'chat-of-b', user: { id: userB.id } });
  });

  it('rejects unauthenticated access across all secondary server APIs and prevents cross-site CSRF mutations', async () => {
    const protectedEndpoints: Array<{ method: 'GET' | 'POST'; path: string }> = [
      { method: 'GET', path: '/api/models' },
      { method: 'GET', path: '/api/models/OpenAI' },
      { method: 'GET', path: '/api/check-env-key?provider=OpenAI' },
      { method: 'GET', path: '/api/configured-providers' },
      { method: 'GET', path: '/api/export-api-keys' },
      { method: 'GET', path: '/api/mcp-check' },
      { method: 'POST', path: '/api/mcp-update-config' },
      { method: 'POST', path: '/api/web-search' },
      { method: 'POST', path: '/api/bug-report' },
      { method: 'GET', path: '/api/git-info' },
      { method: 'GET', path: '/api/git-proxy/github.com/owner/repo.git/info/refs' },
      { method: 'POST', path: '/api/git-proxy/github.com/owner/repo.git/git-upload-pack' },
      { method: 'GET', path: '/api/github-branches?owner=a&repo=b' },
      { method: 'GET', path: '/api/github-stats' },
      { method: 'GET', path: '/api/github-user' },
      { method: 'POST', path: '/api/gitlab-branches' },
      { method: 'POST', path: '/api/gitlab-projects' },
      { method: 'POST', path: '/api/netlify-deploy' },
      { method: 'GET', path: '/api/netlify-user' },
      { method: 'POST', path: '/api/vercel-deploy' },
      { method: 'GET', path: '/api/vercel-user' },
      { method: 'POST', path: '/api/supabase/query' },
      { method: 'POST', path: '/api/supabase/variables' },
      { method: 'GET', path: '/api/system/diagnostics' },
      { method: 'GET', path: '/api/system/disk-info' },
      { method: 'GET', path: '/api/system/git-info' },
      { method: 'POST', path: '/api/update' },
    ];

    for (const endpoint of protectedEndpoints) {
      const headers: HeadersInit = endpoint.method === 'POST' ? { Origin: 'https://orix.dev' } : {};
      const res = (await queryRoute(new Request(`https://orix.dev${endpoint.path}`, { method: endpoint.method, headers }), {
        requestContext: createTestContext(true),
      })) as Response;

      expect(res.status, `expected 401 on unauthenticated ${endpoint.method} ${endpoint.path}`).toBe(401);
    }

    const csrfRes = (await queryRoute(
      new Request('https://orix.dev/api/mcp-update-config', {
        method: 'POST',
        headers: {
          Origin: 'https://evil.example',
          'Sec-Fetch-Site': 'cross-site',
          Cookie: 'sb-orixproj-auth-token=session-user-a',
        },
        body: JSON.stringify({ mcpServers: {} }),
      }),
      { requestContext: createTestContext(true) },
    )) as Response;

    expect(csrfRes.status).toBe(403);
  });

  it('preserves user-owned Supabase query execution with external Authorization PAT alongside ORIX cookie and blocks traversal/stack leaks', async () => {
    mockFetch.mockResolvedValueOnce(Response.json({ rows: [{ id: 1 }] }));

    const queryRes = (await queryRoute(
      new Request('https://orix.dev/api/supabase/query', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: 'sb-orixproj-auth-token=session-user-a',
          Authorization: 'Bearer sbp_user_owned_management_pat',
        },
        body: JSON.stringify({ projectId: 'proj-ref-123', query: 'SELECT 1;' }),
      }),
      { requestContext: createTestContext(true) },
    )) as Response;

    expect(queryRes.status).toBe(200);
    await expect(queryRes.json()).resolves.toEqual({ rows: [{ id: 1 }] });
    expect(mockFetch).toHaveBeenCalledWith(
      'https://api.supabase.com/v1/projects/proj-ref-123/database/query',
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer sbp_user_owned_management_pat' }),
      }),
    );

    const traversalRes = (await queryRoute(
      new Request('https://orix.dev/api/supabase/query', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: 'sb-orixproj-auth-token=session-user-a',
          Authorization: 'Bearer sbp_user_owned_management_pat',
        },
        body: JSON.stringify({ projectId: '../../admin', query: 'SELECT 1;' }),
      }),
      { requestContext: createTestContext(true) },
    )) as Response;
    expect(traversalRes.status).toBe(400);

    mockFetch.mockRejectedValueOnce(new Error('Internal secret host error'));
    const errRes = (await queryRoute(
      new Request('https://orix.dev/api/supabase/query', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: 'sb-orixproj-auth-token=session-user-a',
          Authorization: 'Bearer sbp_user_owned_management_pat',
        },
        body: JSON.stringify({ projectId: 'proj-ref-123', query: 'SELECT 1;' }),
      }),
      { requestContext: createTestContext(true) },
    )) as Response;
    expect(errRes.status).toBe(500);
    const errJson = (await errRes.json()) as { error: Record<string, unknown> };
    expect(errJson.error.stack).toBeUndefined();
  });

  it('blocks SSRF targets on /api/git-proxy/* and /api/gitlab-projects while allowing authenticated public Git HTTPS remotes', async () => {
    for (const ssrfPath of [
      '/api/git-proxy/127.0.0.1/secret',
      '/api/git-proxy/169.254.169.254/latest/meta-data',
      '/api/git-proxy/localhost:8080/internal',
    ]) {
      const res = (await queryRoute(
        new Request(`https://orix.dev${ssrfPath}`, {
          headers: { Cookie: 'sb-orixproj-auth-token=session-user-a' },
        }),
        { requestContext: createTestContext(true) },
      )) as Response;

      expect(res.status, `expected 400 SSRF block for ${ssrfPath}`).toBe(400);
    }

    const gitlabSsrf = (await queryRoute(
      new Request('https://orix.dev/api/gitlab-projects', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: 'sb-orixproj-auth-token=session-user-a',
        },
        body: JSON.stringify({ token: 'glpat-test', gitlabUrl: 'http://127.0.0.1:8080' }),
      }),
      { requestContext: createTestContext(true) },
    )) as Response;
    expect(gitlabSsrf.status).toBe(400);

    mockFetch.mockResolvedValueOnce(new Response('001e# service=git-upload-pack\n0000', { status: 200 }));
    const gitOk = (await queryRoute(
      new Request('https://orix.dev/api/git-proxy/github.com/octocat/Hello-World.git/info/refs?service=git-upload-pack', {
        headers: {
          Cookie: 'sb-orixproj-auth-token=session-user-a',
          Authorization: 'Bearer ghp_upstream_pat',
        },
      }),
      { requestContext: createTestContext(true) },
    )) as Response;
    expect(gitOk.status).toBe(200);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0]?.[0]).toBe(
      'https://github.com/octocat/Hello-World.git/info/refs?service=git-upload-pack',
    );
  });

  it('preserves WebContainer preview compatibility, prevents reflected XSS in /webcontainer/connect/:id, and keeps /api/health secret-free', async () => {
    const previewRes = (await queryRoute(new Request('https://orix.dev/webcontainer/preview/demo-preview-1'), {
      requestContext: createTestContext(false),
    })) as Response;
    expect(previewRes.status).toBe(200);
    await expect(previewRes.json()).resolves.toMatchObject({ previewId: 'demo-preview-1' });

    const xssRes = (await queryRoute(
      new Request("https://orix.dev/webcontainer/connect/demo-1?editorOrigin=';alert(1)//"),
      { requestContext: createTestContext(false) },
    )) as Response;
    expect(xssRes.status).toBe(400);

    const jsProtoRes = (await queryRoute(
      new Request('https://orix.dev/webcontainer/connect/demo-1?editorOrigin=javascript:alert(1)'),
      { requestContext: createTestContext(false) },
    )) as Response;
    expect(jsProtoRes.status).toBe(400);

    const validConnectRes = (await queryRoute(
      new Request('https://orix.dev/webcontainer/connect/demo-1?editorOrigin=https://orix.dev/extra'),
      { requestContext: createTestContext(false) },
    )) as Response;
    expect(validConnectRes.status).toBe(200);
    const html = await validConnectRes.text();
    expect(html).toContain('editorOrigin: "https://orix.dev"');

    const healthRes = (await queryRoute(new Request('https://orix.dev/api/health'), {
      requestContext: createTestContext(false),
    })) as Response;
    expect(healthRes.status).toBe(200);
    const healthText = await healthRes.text();
    expect(healthText).not.toContain('sb_secret_should_never_leak_to_clients');
    expect(healthText).not.toContain('SUPABASE');
  });

  it('prevents open redirects on unauthenticated workspace navigation targets', async () => {
    let thrownRedirect: Response | undefined;

    try {
      await indexRoute.loader({
        request: new Request('https://orix.dev//evil.example/phish'),
        url: new URL('https://orix.dev//evil.example/phish'),
        pattern: '/',
        context: createTestContext(true),
        params: {},
      });
    } catch (thrown) {
      if (thrown instanceof Response) {
        thrownRedirect = thrown;
      }
    }

    expect(thrownRedirect?.status).toBe(302);
    expect(thrownRedirect?.headers.get('Location')).toBe('/auth/login?redirectTo=%2Fstudio');
  });
});
