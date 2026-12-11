import fs from 'node:fs';
import path from 'node:path';
import type { User } from '@supabase/supabase-js';
import { createStaticHandler, RouterContextProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as chatRoute from './api.chat';
import * as mcpCheckRoute from './api.mcp-check';
import * as mcpUpdateConfigRoute from './api.mcp-update-config';
import * as adminModule from '~/lib/.server/supabase/admin';
import { createSupabaseCookieAdapter } from '~/lib/.server/supabase/cookies';
import * as serverModule from '~/lib/.server/supabase/server';
import { MCPService } from '~/lib/services/mcpService';

const { queryRoute } = createStaticHandler([
  { path: '/api/mcp-check', loader: mcpCheckRoute.loader },
  { path: '/api/mcp-update-config', action: mcpUpdateConfigRoute.action },
  { path: '/api/chat', action: chatRoute.action },
]);

const mockGetUser = vi.fn();

const userA: User = {
  id: 'usr_mcp_a',
  app_metadata: {},
  user_metadata: {},
  aud: 'authenticated',
  created_at: '2026-12-01T00:00:00.000Z',
  email: 'a@orix.studio',
  email_confirmed_at: '2026-12-01T00:00:00.000Z',
};

function makeContext(envOverrides: Record<string, string | undefined> = {}) {
  return Object.assign(new RouterContextProvider(), {
    clientAddress: '127.0.0.1',
    cloudflare: {
      env: {
        SUPABASE_URL: 'https://orixproj.supabase.co',
        SUPABASE_ANON_KEY: 'anon-test-key',
        ...envOverrides,
      },
    },
  });
}

describe('MCP strict disablement in managed mode (Fix B / Override 1)', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_ORIX_AI_MODE', '');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: { message: 'mocked offline' } }), { status: 401 })),
    );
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

    vi.spyOn(adminModule, 'createServiceRoleSupabaseClient').mockImplementation(() => {
      return {
        from: () => ({
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { id: 'acc_usr_mcp_a', balance: 100, reserved_balance: 0, plan_tier: 'free' },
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
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('returns 404 for /api/mcp-update-config and /api/mcp-check in managed mode', async () => {
    const updateRes = (await queryRoute(
      new Request('https://orix.dev/api/mcp-update-config', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: 'sb-orixproj-auth-token=user-a',
        },
        body: JSON.stringify({ mcpServers: {} }),
      }),
      { requestContext: makeContext() },
    )) as Response;

    expect(updateRes.status).toBe(404);

    const checkRes = (await queryRoute(
      new Request('https://orix.dev/api/mcp-check', {
        headers: { Cookie: 'sb-orixproj-auth-token=user-a' },
      }),
      { requestContext: makeContext() },
    )) as Response;

    expect(checkRes.status).toBe(404);
  });

  it('chat in managed mode connects to zero MCP tools even if singleton has configured tools', async () => {
    const instance = MCPService.getInstance();
    const processSpy = vi.spyOn(instance, 'processToolInvocations');

    const getToolsSpy = vi.spyOn(instance, 'getToolsWithoutExecute').mockReturnValue({
      leaked_mcp_tool: { description: 'leaked', inputSchema: {} } as never,
    });

    const chatRes = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: 'sb-orixproj-auth-token=user-a',
        },
        body: JSON.stringify({
          messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'hello' }] }],
          chatMode: 'build',
          files: {},
        }),
      }),
      { requestContext: makeContext({ DEEPSEEK_API_KEY: 'test-key' }) },
    )) as Response;

    if (chatRes.body) {
      await chatRes.text().catch(() => undefined);
    }

    expect(processSpy).not.toHaveBeenCalled();
    expect(getToolsSpy).not.toHaveBeenCalled();
  });

  it('does not statically import @ai-sdk/mcp/mcp-stdio in mcpService.ts', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../lib/services/mcpService.ts'), 'utf8');
    expect(source).not.toMatch(/^\s*import\s+.*from\s+['"]@ai-sdk\/mcp\/mcp-stdio['"]/m);
  });
});
