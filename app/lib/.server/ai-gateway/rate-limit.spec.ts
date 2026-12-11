import type { User } from '@supabase/supabase-js';
import { createStaticHandler, RouterContextProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { consumePlanRateLimit, resetGatewayStateForTesting } from '~/lib/.server/ai-gateway';
import { ApiError } from '~/lib/.server/api/errors';
import { consumeEndpointRateLimit, resolveRateLimitBackend } from '~/lib/.server/rate-limit';
import * as adminModule from '~/lib/.server/supabase/admin';
import { createSupabaseCookieAdapter } from '~/lib/.server/supabase/cookies';
import * as serverModule from '~/lib/.server/supabase/server';
import { resetSecurityRateLimiterForTesting } from '~/lib/security';
import * as bugReportRoute from '~/routes/api.bug-report';
import * as enhancerRoute from '~/routes/api.enhancer';
import * as llmCallRoute from '~/routes/api.llmcall';

const { queryRoute } = createStaticHandler([
  { path: '/api/llmcall', action: llmCallRoute.action },
  { path: '/api/enhancer', action: enhancerRoute.action },
  { path: '/api/bug-report', action: bugReportRoute.action },
]);

const verifiedUser: User = {
  id: 'usr_pg_ratelimit_1',
  app_metadata: {},
  user_metadata: {},
  aud: 'authenticated',
  created_at: '2026-12-01T00:00:00.000Z',
  email: 'ratelimit@orix.studio',
  email_confirmed_at: '2026-12-01T00:00:00.000Z',
};

function makeContext(envOverrides: Record<string, string | undefined> = {}, clientAddress?: string) {
  return Object.assign(new RouterContextProvider(), {
    ...(clientAddress ? { clientAddress } : {}),
    cloudflare: {
      ctx: { waitUntil: () => undefined },
      env: {
        SUPABASE_URL: 'https://orixproj.supabase.co',
        SUPABASE_ANON_KEY: 'anon-test-key',
        SUPABASE_SERVICE_ROLE_KEY: 'service-role-test-key',
        ORIX_RATE_LIMIT_BACKEND: 'postgres',
        ORIX_AI_MODE: 'managed',
        DEEPSEEK_API_KEY: 'sk-deepseek-test',
        ...envOverrides,
      },
    },
  });
}

describe('Postgres rate limiter & reservation ordering', () => {
  let mockRpc: ReturnType<typeof vi.fn>;
  let mockGetUser: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.stubEnv('ORIX_RATE_LIMIT_BACKEND', 'postgres');
    resetGatewayStateForTesting();
    resetSecurityRateLimiterForTesting();

    mockGetUser = vi.fn().mockResolvedValue({ data: { user: verifiedUser }, error: null });
    vi.spyOn(serverModule, 'createServerSupabaseClient').mockImplementation((request: Request) => {
      const cookieAdapter = createSupabaseCookieAdapter(request);
      return {
        supabase: { auth: { getUser: mockGetUser } } as never,
        headers: cookieAdapter.headers,
        cookieAdapter,
      };
    });

    mockRpc = vi.fn(async (fnName: string) => {
      if (fnName === 'consume_rate_limit') {
        return { data: [{ allowed: true, remaining: 2, retry_after_seconds: 0 }], error: null };
      }

      if (fnName === 'reserve_credits') {
        return { data: [{ reservation_id: 'res_pg_1', remaining_balance: 98 }], error: null };
      }

      return { data: null, error: null };
    });

    vi.spyOn(adminModule, 'createServiceRoleSupabaseClient').mockImplementation(() => {
      return {
        from: () => ({
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { id: 'acc_pg_1', balance: 100, reserved_balance: 0, plan_tier: 'free' },
                error: null,
              }),
            }),
          }),
          insert: () => ({ error: null }),
        }),
        rpc: mockRpc,
      } as never;
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    resetGatewayStateForTesting();
    resetSecurityRateLimiterForTesting();
  });

  it('calls Postgres consume_rate_limit RPC with minute and hour windows when Postgres backend is active', async () => {
    await consumePlanRateLimit(
      verifiedUser.id,
      '/api/chat',
      {
        SUPABASE_URL: 'https://orixproj.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: 'service-role-test-key',
        ORIX_RATE_LIMIT_BACKEND: 'postgres',
      },
      'free',
    );

    const rateCalls = mockRpc.mock.calls.filter(([fn]) => fn === 'consume_rate_limit');
    expect(rateCalls).toHaveLength(2);
    expect(rateCalls[0]?.[1]).toEqual({
      p_key: `${verifiedUser.id}:/api/chat:free:min`,
      p_window_seconds: 60,
      p_limit: 3,
    });
    expect(rateCalls[1]?.[1]).toEqual({
      p_key: `${verifiedUser.id}:/api/chat:free:hr`,
      p_window_seconds: 3600,
      p_limit: 15,
    });
  });

  it('fails closed with 503 "temporarily unavailable, you were not charged" when Postgres consume_rate_limit errors', async () => {
    mockRpc.mockImplementation(async (fnName: string) => {
      if (fnName === 'consume_rate_limit') {
        return { data: null, error: { message: 'connection refused' } };
      }

      return { data: null, error: null };
    });

    await expect(
      consumePlanRateLimit(
        verifiedUser.id,
        '/api/chat',
        {
          SUPABASE_URL: 'https://orixproj.supabase.co',
          SUPABASE_SERVICE_ROLE_KEY: 'service-role-test-key',
          ORIX_RATE_LIMIT_BACKEND: 'postgres',
        },
        'free',
      ),
    ).rejects.toMatchObject({
      status: 503,
      message: expect.stringContaining('temporarily unavailable, you were not charged'),
    } satisfies Partial<ApiError>);
  });

  it('/api/llmcall returns 429 or 503 BEFORE creating any credit reservation and never double-counts rate limits', async () => {
    mockRpc.mockImplementation(async (fnName: string) => {
      if (fnName === 'consume_rate_limit') {
        return { data: [{ allowed: false, remaining: 0, retry_after_seconds: 42 }], error: null };
      }

      if (fnName === 'reserve_credits') {
        return { data: [{ reservation_id: 'res_should_not_exist' }], error: null };
      }

      return { data: null, error: null };
    });

    const res429 = (await queryRoute(
      new Request('https://orix.dev/api/llmcall', {
        method: 'POST',
        headers: {
          Cookie: 'sb-orixproj-auth-token=sess-1',
          Origin: 'https://orix.dev',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          system: 'sys',
          message: 'hello',
          model: 'deepseek-chat',
          provider: { name: 'Deepseek' },
        }),
      }),
      { requestContext: makeContext({}, '198.51.100.1') },
    )) as Response;

    expect(res429.status).toBe(429);
    expect(mockRpc.mock.calls.filter(([fn]) => fn === 'reserve_credits')).toHaveLength(0);

    mockRpc.mockClear();
    mockRpc.mockImplementation(async (fnName: string) => {
      if (fnName === 'consume_rate_limit') {
        return { data: null, error: { message: 'db down' } };
      }

      if (fnName === 'reserve_credits') {
        return { data: [{ reservation_id: 'res_should_not_exist' }], error: null };
      }

      return { data: null, error: null };
    });

    const res503 = (await queryRoute(
      new Request('https://orix.dev/api/llmcall', {
        method: 'POST',
        headers: {
          Cookie: 'sb-orixproj-auth-token=sess-1',
          Origin: 'https://orix.dev',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          system: 'sys',
          message: 'hello',
          model: 'deepseek-chat',
          provider: { name: 'Deepseek' },
        }),
      }),
      { requestContext: makeContext({}, '198.51.100.1') },
    )) as Response;

    expect(res503.status).toBe(503);
    expect(await res503.text()).toContain('temporarily unavailable, you were not charged');
    expect(mockRpc.mock.calls.filter(([fn]) => fn === 'reserve_credits')).toHaveLength(0);
  });

  it('/api/enhancer returns 429 or 503 BEFORE creating any credit reservation', async () => {
    mockRpc.mockImplementation(async (fnName: string) => {
      if (fnName === 'consume_rate_limit') {
        return { data: [{ allowed: false, remaining: 0, retry_after_seconds: 15 }], error: null };
      }

      return { data: [{ reservation_id: 'res_should_not_exist' }], error: null };
    });

    const res429 = (await queryRoute(
      new Request('https://orix.dev/api/enhancer', {
        method: 'POST',
        headers: {
          Cookie: 'sb-orixproj-auth-token=sess-1',
          Origin: 'https://orix.dev',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          message: 'build a landing page',
        }),
      }),
      { requestContext: makeContext({}, '198.51.100.1') },
    )) as Response;

    expect(res429.status).toBe(429);
    expect(mockRpc.mock.calls.filter(([fn]) => fn === 'reserve_credits')).toHaveLength(0);
  });

  it('/api/llmcall checks consume_rate_limit before reserving and does not double-count inside gateway', async () => {
    const callOrder: Array<{ fn: string; key?: string }> = [];
    mockRpc.mockImplementation(async (fnName: string, params?: Record<string, unknown>) => {
      callOrder.push({ fn: fnName, key: typeof params?.p_key === 'string' ? params.p_key : undefined });

      if (fnName === 'consume_rate_limit') {
        return { data: [{ allowed: true, remaining: 2, retry_after_seconds: 0 }], error: null };
      }

      if (fnName === 'reserve_credits') {
        return {
          data: { reservation_id: 'res_once', amount_reserved: 1, available_balance: 99, reserved_balance: 1 },
          error: null,
        };
      }

      if (fnName === 'settle_credit_reservation') {
        return {
          data: {
            status: 'settled',
            reservation_id: 'res_once',
            amount_reserved: 1,
            amount_settled: 1,
            amount_refunded: 0,
            available_balance: 99,
            reserved_balance: 0,
          },
          error: null,
        };
      }

      return { data: null, error: null };
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          id: 'chatcmpl-test',
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model: 'deepseek-chat',
          choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
        }),
      ),
    );

    const res = (await queryRoute(
      new Request('https://orix.dev/api/llmcall', {
        method: 'POST',
        headers: {
          Cookie: 'sb-orixproj-auth-token=sess-1',
          Origin: 'https://orix.dev',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          system: 'sys',
          message: 'hello',
          model: 'deepseek-chat',
          provider: { name: 'Deepseek' },
          streamOutput: false,
        }),
      }),
      { requestContext: makeContext({}, '198.51.100.1') },
    )) as Response;

    expect(res.status).toBe(200);

    const planRateCalls = callOrder.filter(
      (entry) => entry.fn === 'consume_rate_limit' && entry.key?.includes('/api/llmcall:free:'),
    );
    expect(planRateCalls).toHaveLength(2); // 1 min + 1 hr (gateway did NOT double-count)

    const planRateIndex = callOrder.findIndex(
      (entry) => entry.fn === 'consume_rate_limit' && entry.key?.includes('/api/llmcall:free:'),
    );

    const reserveIndex = callOrder.findIndex((entry) => entry.fn === 'reserve_credits');
    expect(planRateIndex).toBeGreaterThanOrEqual(0);
    expect(reserveIndex).toBeGreaterThan(planRateIndex);
  });

  it('/api/bug-report limits authenticated user by user id without 503 when client IP is missing in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    mockRpc.mockImplementation(async (fnName: string) => {
      if (fnName === 'consume_rate_limit') {
        return { data: [{ allowed: false, remaining: 0, retry_after_seconds: 120 }], error: null };
      }

      return { data: null, error: null };
    });

    const form = new FormData();
    form.set('title', 'Bug title example');
    form.set('description', 'Detailed bug description here for test');

    const res = (await queryRoute(
      new Request('https://orix.dev/api/bug-report', {
        method: 'POST',
        headers: {
          Cookie: 'sb-orixproj-auth-token=sess-1',
          Origin: 'https://orix.dev',
        },
        body: form,
      }),
      { requestContext: makeContext({}, undefined) },
    )) as Response;

    expect(res.status).toBe(429);

    const rateCall = mockRpc.mock.calls.find(
      ([fn, params]) =>
        fn === 'consume_rate_limit' && String((params as { p_key?: string }).p_key ?? '').includes('bug-report'),
    );
    expect(rateCall?.[1]).toMatchObject({
      p_key: `bug-report:user:${verifiedUser.id}`,
      p_limit: 5,
      p_window_seconds: 3600,
    });
  });

  it('cheap non-AI routes fail open with a logged warning when Postgres consume_rate_limit errors', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    mockRpc.mockImplementation(async (fnName: string) => {
      if (fnName === 'consume_rate_limit') {
        return { data: null, error: { message: 'timeout talking to postgres' } };
      }

      return { data: null, error: null };
    });

    const result = await consumeEndpointRateLimit({
      key: 'git-proxy:user:usr_1',
      limit: 60,
      windowMs: 60_000,
      context: makeContext(),
    });

    expect(result.allowed).toBe(true);
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('WARN'), expect.stringContaining('failed open'));
  });

  it('never silently falls back to memory in production when backend override is unset', () => {
    vi.stubEnv('ORIX_RATE_LIMIT_BACKEND', '');
    vi.stubEnv('NODE_ENV', 'production');

    expect(resolveRateLimitBackend({ NODE_ENV: 'production' })).toBe('postgres');
    expect(resolveRateLimitBackend({ NODE_ENV: 'development' })).toBe('memory');
  });
});
