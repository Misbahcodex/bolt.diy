import type { User } from '@supabase/supabase-js';
import { createStaticHandler, RouterContextProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  consumePlanRateLimit,
  evaluateAutoPilotPreFilter,
  getAutoPilotTierCreditCost,
  getPlanRateLimits,
  resetGatewayStateForTesting,
  resolveAutoPilotRoute,
  resolveGatewayTargets,
  subscribeGatewayUsage,
  type GatewayUsageMetadata,
} from './index';
import { createCreditReservationSession, getTierCreditCost, TIER_CREDIT_COSTS } from '~/lib/.server/billing';
import * as adminModule from '~/lib/.server/supabase/admin';
import { createSupabaseCookieAdapter } from '~/lib/.server/supabase/cookies';
import * as serverModule from '~/lib/.server/supabase/server';
import * as chatRoute from '~/routes/api.chat';

const DEEPSEEK_KEY = 'sk-deepseek-autopilot-test';
const ZAI_KEY = 'sk-zai-autopilot-test';
const MOONSHOT_KEY = 'sk-moonshot-autopilot-test';
const QWEN_KEY = 'sk-qwen-autopilot-test';
const ANTHROPIC_KEY = 'sk-ant-autopilot-test';

const freeUser: User = {
  id: 'usr_ap_free_1111',
  app_metadata: {},
  user_metadata: { full_name: 'Free AutoPilot' },
  aud: 'authenticated',
  created_at: '2026-12-01T00:00:00.000Z',
  email: 'free-ap@orix.studio',
  email_confirmed_at: '2026-12-01T00:01:00.000Z',
};

const proUser: User = {
  id: 'usr_ap_pro_2222',
  app_metadata: {},
  user_metadata: { full_name: 'Pro AutoPilot' },
  aud: 'authenticated',
  created_at: '2026-12-01T00:00:00.000Z',
  email: 'pro-ap@orix.studio',
  email_confirmed_at: '2026-12-01T00:01:00.000Z',
};

function createTestContext(envOverrides: Record<string, string | undefined> = {}) {
  return Object.assign(new RouterContextProvider(), {
    clientAddress: '127.0.0.1',
    cloudflare: {
      env: {
        SUPABASE_URL: 'https://orixproj.supabase.co',
        SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.anon-ap-test',
        SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_autopilot_test_key',
        ORIX_ENFORCE_CREDITS: 'true',
        DEEPSEEK_API_KEY: DEEPSEEK_KEY,
        ...envOverrides,
      },
    },
  });
}

function buildClassifierJsonResponse(
  content: string,
  model = 'glm-4.5-air',
  usage = { prompt_tokens: 40, completion_tokens: 8, total_tokens: 48 },
): Response {
  return Response.json(
    {
      id: 'chatcmpl-clf-1',
      object: 'chat.completion',
      created: 1764070000,
      model,
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content },
          finish_reason: 'stop',
        },
      ],
      usage,
    },
    { status: 200 },
  );
}

function buildOpenAISseResponse(
  chunks: string[],
  options: {
    model?: string;
    finishReason?: string;
    usage?: {
      prompt_tokens: number;
      completion_tokens: number;
      total_tokens: number;
      prompt_cache_hit_tokens?: number;
    };
  } = {},
): Response {
  const encoder = new TextEncoder();
  const model = options.model ?? 'deepseek-flash';
  const finishReason = options.finishReason ?? 'stop';
  const usage = options.usage ?? {
    prompt_tokens: 120,
    completion_tokens: 45,
    total_tokens: 165,
    prompt_cache_hit_tokens: 20,
  };

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const content of chunks) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              id: 'chatcmpl-ap',
              object: 'chat.completion.chunk',
              created: 1764070000,
              model,
              choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
            })}\n\n`,
          ),
        );
      }

      controller.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({
            id: 'chatcmpl-ap',
            object: 'chat.completion.chunk',
            created: 1764070001,
            model,
            choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
            usage,
          })}\n\n`,
        ),
      );
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
  });
}

function buildToolCallSseResponse(
  toolCalls: Array<{ id: string; name: string; arguments: object }>,
  usage = { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140 },
): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({
            id: 'chatcmpl-tool',
            object: 'chat.completion.chunk',
            model: 'deepseek-flash',
            choices: [
              {
                index: 0,
                delta: {
                  role: 'assistant',
                  tool_calls: toolCalls.map((tc, index) => ({
                    index,
                    id: tc.id,
                    type: 'function',
                    function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
                  })),
                },
                finish_reason: null,
              },
            ],
          })}\n\n`,
        ),
      );
      controller.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({
            id: 'chatcmpl-tool',
            object: 'chat.completion.chunk',
            model: 'deepseek-flash',
            choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
            usage,
          })}\n\n`,
        ),
      );
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });

  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
}

interface MockBillingState {
  planTier: 'free' | 'pro' | 'enterprise';
  balance: number;
  rpcCalls: Array<{ fn: string; args: Record<string, unknown> }>;
  auditInserts: Array<Record<string, unknown>>;
}

function setupMockSupabase(state: MockBillingState) {
  vi.spyOn(adminModule, 'createServiceRoleSupabaseClient').mockReturnValue({
    from: (table: string) => {
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { plan_tier: state.planTier }, error: null }),
            }),
          }),
        };
      }

      if (table === 'credit_accounts') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { id: 'acc_ap_1', balance: state.balance, reserved_balance: 0 },
                error: null,
              }),
            }),
          }),
        };
      }

      if (table === 'api_audit_logs') {
        return {
          insert: async (row: Record<string, unknown>) => {
            state.auditInserts.push(row);
            return { data: null, error: null };
          },
        };
      }

      return { insert: async () => ({ data: null, error: null }) };
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      state.rpcCalls.push({ fn, args });

      if (fn === 'reserve_credits') {
        const amount = Number(args.p_amount ?? 0);
        if (state.balance < amount) {
          return {
            data: null,
            error: { message: 'Insufficient credits: available balance is below requested reservation' },
          };
        }

        state.balance = Number((state.balance - amount).toFixed(4));
        return {
          data: {
            reservation_id: `res_${state.rpcCalls.length}`,
            account_id: 'acc_ap_1',
            user_id: args.p_user_id,
            amount_reserved: amount,
            available_balance: state.balance,
            reserved_balance: amount,
            expires_at: '2026-12-30T00:00:00.000Z',
          },
          error: null,
        };
      }

      if (fn === 'settle_credit_reservation') {
        const actual = Number(args.p_actual_usage ?? 0);
        return {
          data: {
            status: 'settled',
            reservation_id: args.p_reservation_id,
            amount_reserved: actual,
            amount_settled: actual,
            amount_refunded: 0,
            available_balance: state.balance,
            reserved_balance: 0,
          },
          error: null,
        };
      }

      if (fn === 'cancel_credit_reservation') {
        return {
          data: {
            status: 'cancelled',
            reservation_id: args.p_reservation_id,
            amount_reserved: 0,
            amount_refunded: 0,
            available_balance: state.balance,
            reserved_balance: 0,
          },
          error: null,
        };
      }

      return { data: null, error: null };
    },
  } as never);
}

describe('ORIX Auto-Pilot Orchestrator', () => {
  const fetchMock = vi.fn<typeof fetch>();
  let activeAuthUser: User = freeUser;
  let capturedUsage: GatewayUsageMetadata[] = [];
  let unsubscribeUsage: (() => void) | undefined;

  beforeEach(() => {
    resetGatewayStateForTesting();
    activeAuthUser = freeUser;
    capturedUsage = [];
    unsubscribeUsage = subscribeGatewayUsage((meta) => capturedUsage.push(meta));

    vi.spyOn(serverModule, 'createServerSupabaseClient').mockImplementation((request: Request) => {
      const cookieAdapter = createSupabaseCookieAdapter(request);
      return {
        supabase: {
          auth: {
            getUser: async () => ({ data: { user: activeAuthUser }, error: null }),
          },
        } as never,
        headers: cookieAdapter.headers,
        cookieAdapter,
      };
    });

    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    unsubscribeUsage?.();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('1. routes rule-based pre-filter prompts to Tier 1 at zero classifier token cost and charges 1 credit + logs margin telemetry', async () => {
    expect(evaluateAutoPilotPreFilter({ promptText: 'Hi', fileCount: 0, chatMode: 'build' })).toMatchObject({
      decided: true,
      tier: 1,
      source: 'pre-filter',
      reason: 'simple_keyword_match',
    });
    expect(
      evaluateAutoPilotPreFilter({ promptText: 'Explain what React useEffect cleanup does', fileCount: 2, chatMode: 'discuss' }),
    ).toMatchObject({ decided: true, tier: 1, source: 'pre-filter' });
    expect(
      evaluateAutoPilotPreFilter({ promptText: 'Change color of header badge', fileCount: 3, chatMode: 'build' }),
    ).toMatchObject({ decided: true, tier: 1, source: 'pre-filter' });

    // Prompts outside pre-filter rules remain undecided so classifier decides
    expect(
      evaluateAutoPilotPreFilter({ promptText: 'Build a collaborative task board with filters', fileCount: 0, chatMode: 'build' }),
    ).toMatchObject({ decided: false, reason: 'undecided' });
    expect(
      evaluateAutoPilotPreFilter({ promptText: 'Refactor PostgreSQL RLS schema migration', fileCount: 2, chatMode: 'build' }),
    ).toMatchObject({ decided: false, reason: 'complex_keyword_detected' });
    expect(
      evaluateAutoPilotPreFilter({ promptText: 'Change color', fileCount: 25, chatMode: 'build' }),
    ).toMatchObject({ decided: false, reason: 'undecided' });

    const billing: MockBillingState = { planTier: 'free', balance: 100, rpcCalls: [], auditInserts: [] };
    setupMockSupabase(billing);
    fetchMock.mockResolvedValueOnce(
      buildOpenAISseResponse(['Hello! Happy to help.'], {
        model: 'deepseek-flash',
        usage: { prompt_tokens: 180, completion_tokens: 24, total_tokens: 204, prompt_cache_hit_tokens: 0 },
      }),
    );

    const { queryRoute } = createStaticHandler([{ path: '/api/chat', action: chatRoute.action }]);
    const res = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev', Cookie: 'sb-orixproj-auth-token=free-jwt' },
        body: JSON.stringify({
          chatMode: 'discuss',
          messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Hi' }] }],
        }),
      }),
      { requestContext: createTestContext({ ORIX_TIER_1_MODELS: 'deepseek:deepseek-flash' }) },
    )) as Response;

    expect(res.status).toBe(200);
    const sse = await res.text();
    expect(sse).toContain('"tier":1');
    expect(sse).toContain('"tierCredits":1');
    expect(sse).toContain('"routingSource":"pre-filter"');

    // Zero classifier calls -> only 1 upstream fetch
    expect(fetchMock).toHaveBeenCalledTimes(1);

    expect(billing.rpcCalls.filter((c) => c.fn === 'reserve_credits')).toHaveLength(1);
    expect(billing.rpcCalls.find((c) => c.fn === 'reserve_credits')?.args.p_amount).toBe(1);
    expect(billing.rpcCalls.find((c) => c.fn === 'settle_credit_reservation')?.args.p_actual_usage).toBe(1);
    expect(billing.balance).toBe(99);

    expect(billing.auditInserts).toHaveLength(1);
    const auditRow = billing.auditInserts[0];
    expect(auditRow.credits_charged).toBe(1);
    const details = JSON.parse(String(auditRow.internal_error_details));
    expect(details).toMatchObject({
      telemetryKind: 'autopilot_margin',
      tier: 1,
      routingSource: 'pre-filter',
      planTier: 'free',
      billedCredits: 1,
    });
    expect(typeof details.actualTokenCostCredits).toBe('number');
    expect(typeof details.estimatedUsdCost).toBe('number');
    expect(details.classifierTokens).toBeUndefined();
  });

  it('2. invokes lightweight classifier on undecided prompts for Tier 2 (2 credits) & fails safe to Tier 2 on classifier errors', async () => {
    const billing: MockBillingState = { planTier: 'free', balance: 50, rpcCalls: [], auditInserts: [] };
    setupMockSupabase(billing);

    // 1st call = cheapest Tier 1 model (zai:glm-4.5-air) returns {"tier": 2}
    // 2nd call = Tier 2 model (moonshot:kimi-latest) returns SSE
    fetchMock
      .mockResolvedValueOnce(buildClassifierJsonResponse('{"tier": 2}', 'glm-4.5-air'))
      .mockResolvedValueOnce(
        buildOpenAISseResponse(['<boltArtifact id="kanban" title="Kanban"><boltAction type="file" filePath="src/App.tsx">export default function App(){return null}</boltAction></boltArtifact>'], {
          model: 'kimi-latest',
          usage: { prompt_tokens: 400, completion_tokens: 150, total_tokens: 550 },
        }),
      );

    const { queryRoute } = createStaticHandler([{ path: '/api/chat', action: chatRoute.action }]);
    const env = {
      ZAI_API_KEY: ZAI_KEY,
      MOONSHOT_API_KEY: MOONSHOT_KEY,
      ORIX_TIER_1_MODELS: 'zai:glm-4.5-air,deepseek:deepseek-flash',
      ORIX_TIER_2_MODELS: 'moonshot:kimi-latest,deepseek:deepseek-flash',
    };

    const res = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev', Cookie: 'sb-orixproj-auth-token=free-jwt' },
        body: JSON.stringify({
          chatMode: 'build',
          agentMode: false,
          messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Build a drag and drop Kanban board with local persistence' }] }],
        }),
      }),
      { requestContext: createTestContext(env) },
    )) as Response;

    expect(res.status).toBe(200);
    const sse = await res.text();
    expect(sse).toContain('"tier":2');
    expect(sse).toContain('"tierCredits":2');
    expect(sse).toContain('"routingSource":"classifier"');

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0][0])).toContain('api.z.ai');
    expect(String(fetchMock.mock.calls[1][0])).toContain('api.moonshot.ai');

    expect(billing.rpcCalls.find((c) => c.fn === 'reserve_credits')?.args.p_amount).toBe(2);
    expect(billing.rpcCalls.find((c) => c.fn === 'settle_credit_reservation')?.args.p_actual_usage).toBe(2);
    expect(billing.balance).toBe(48);

    const marginDetails = JSON.parse(String(billing.auditInserts[0].internal_error_details));
    expect(marginDetails.classifierTokens).toMatchObject({ provider: 'zai', model: 'glm-4.5-air', totalTokens: 48 });

    // Classifier upstream outage or unparseable reply fails safe to Tier 2
    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(Response.json({ error: { message: 'Classifier down' } }, { status: 500 }));
    const failSafeDecision = await resolveAutoPilotRoute({
      promptText: 'Build an interactive analytics dashboard',
      fileCount: 2,
      chatMode: 'build',
      planTier: 'free',
      userId: freeUser.id,
      serverEnv: { DEEPSEEK_API_KEY: DEEPSEEK_KEY },
    });
    expect(failSafeDecision).toMatchObject({
      tier: 2,
      policyId: 'tier_2',
      tierCredits: 2,
      source: 'classifier_fallback',
    });

    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(buildClassifierJsonResponse('not-a-valid-tier-label', 'deepseek-flash'));
    const invalidJsonDecision = await resolveAutoPilotRoute({
      promptText: 'Create an invoice editor widget',
      fileCount: 0,
      chatMode: 'build',
      planTier: 'free',
      userId: freeUser.id,
      serverEnv: { DEEPSEEK_API_KEY: DEEPSEEK_KEY },
    });
    expect(invalidJsonDecision).toMatchObject({
      tier: 2,
      tierCredits: 2,
      source: 'classifier_fallback',
    });
  });

  it('3. resolves env-driven Tier -> model mappings, fails over across configured providers, and supports DeepSeek-only mode', async () => {
    expect(TIER_CREDIT_COSTS).toEqual({ 1: 1, 2: 2, 3: 5 });
    expect(getAutoPilotTierCreditCost(3)).toBe(5);
    expect(getTierCreditCost(2)).toBe(2);

    const multiEnv = {
      DEEPSEEK_API_KEY: DEEPSEEK_KEY,
      ZAI_API_KEY: ZAI_KEY,
      MOONSHOT_API_KEY: MOONSHOT_KEY,
      QWEN_API_KEY: QWEN_KEY,
      ANTHROPIC_API_KEY: ANTHROPIC_KEY,
      ORIX_TIER_1_MODELS: 'zai:glm-4.5-air,deepseek:deepseek-flash',
      ORIX_TIER_2_MODELS: 'zai:glm-4.6,moonshot:kimi-latest,deepseek:deepseek-flash',
      ORIX_TIER_3_MODELS: 'anthropic:claude-3-5-sonnet-20241022,zai:glm-4.6,deepseek:deepseek-flash',
    };

    expect(resolveGatewayTargets(multiEnv, 'tier_1').map((t) => `${t.providerId}:${t.modelId}`)).toEqual([
      'zai:glm-4.5-air',
      'deepseek:deepseek-flash',
    ]);
    expect(resolveGatewayTargets(multiEnv, 'tier_2').map((t) => `${t.providerId}:${t.modelId}`)).toEqual([
      'zai:glm-4.6',
      'moonshot:kimi-latest',
      'deepseek:deepseek-flash',
    ]);
    expect(resolveGatewayTargets(multiEnv, 'tier_3').map((t) => `${t.providerId}:${t.modelId}`)).toEqual([
      'anthropic:claude-3-5-sonnet-20241022',
      'zai:glm-4.6',
      'deepseek:deepseek-flash',
    ]);

    // DeepSeek-only works identically for all tiers when other provider keys are absent
    const deepseekOnlyEnv = { DEEPSEEK_API_KEY: DEEPSEEK_KEY };
    expect(resolveGatewayTargets(deepseekOnlyEnv, 'tier_1').map((t) => `${t.providerId}:${t.modelId}`)).toEqual([
      'deepseek:deepseek-flash',
    ]);
    expect(resolveGatewayTargets(deepseekOnlyEnv, 'tier_2').map((t) => `${t.providerId}:${t.modelId}`)).toEqual([
      'deepseek:deepseek-flash',
    ]);
    expect(resolveGatewayTargets(deepseekOnlyEnv, 'tier_3').map((t) => `${t.providerId}:${t.modelId}`)).toEqual([
      'deepseek:deepseek-flash',
    ]);

    // Multi-provider Tier 2 failover: zai (503) -> moonshot (429) -> deepseek (200 SSE)
    const billing: MockBillingState = { planTier: 'free', balance: 20, rpcCalls: [], auditInserts: [] };
    setupMockSupabase(billing);
    fetchMock
      .mockResolvedValueOnce(Response.json({ error: { message: 'ZAI unavailable' } }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ error: { message: 'Moonshot rate limited' } }, { status: 429 }))
      .mockResolvedValueOnce(buildOpenAISseResponse(['Recovered via DeepSeek!']));

    const { queryRoute } = createStaticHandler([{ path: '/api/chat', action: chatRoute.action }]);
    const res = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev', Cookie: 'sb-orixproj-auth-token=free-jwt' },
        body: JSON.stringify({
          chatMode: 'build',
          agentMode: false,
          requestedTier: 2,
          messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Create landing page' }] }],
        }),
      }),
      { requestContext: createTestContext(multiEnv) },
    )) as Response;

    expect(res.status).toBe(200);
    const sse = await res.text();
    expect(sse).toContain('Recovered via DeepSeek!');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[0][0])).toContain('api.z.ai');
    expect(String(fetchMock.mock.calls[1][0])).toContain('api.moonshot.ai');
    expect(String(fetchMock.mock.calls[2][0])).toContain('api.deepseek.com');

    // Only one credit charge despite 2 failovers
    expect(billing.rpcCalls.filter((c) => c.fn === 'reserve_credits')).toHaveLength(1);
    expect(billing.rpcCalls.filter((c) => c.fn === 'settle_credit_reservation')).toHaveLength(1);
    expect(billing.balance).toBe(18);
  });

  it('4. enforces Free-plan Tier-3 lock server-side (403 on explicit Tier 3 + cap auto Tier 3 to Tier 2), allows Pro Tier 3 (5 credits), and enforces per-plan rate limits', async () => {
    const billing: MockBillingState = { planTier: 'free', balance: 50, rpcCalls: [], auditInserts: [] };
    setupMockSupabase(billing);

    const { queryRoute } = createStaticHandler([{ path: '/api/chat', action: chatRoute.action }]);

    // 4a) Free plan explicit requestedTier: 3 -> HTTP 403 before LLM or credit charge
    const explicitLockedRes = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev', Cookie: 'sb-orixproj-auth-token=free-jwt' },
        body: JSON.stringify({
          chatMode: 'build',
          requestedTier: 3,
          messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Design PostgreSQL RLS architecture' }] }],
        }),
      }),
      { requestContext: createTestContext() },
    )) as Response;

    expect(explicitLockedRes.status).toBe(403);
    const lockedJson = (await explicitLockedRes.json()) as { code: string; upgradeRequired: boolean };
    expect(lockedJson.code).toBe('tier_3_locked');
    expect(lockedJson.upgradeRequired).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(billing.rpcCalls).toHaveLength(0);

    // 4b) Free plan deepReasoning: true -> HTTP 403
    const deepLockedRes = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev', Cookie: 'sb-orixproj-auth-token=free-jwt' },
        body: JSON.stringify({
          chatMode: 'build',
          deepReasoning: true,
          messages: [{ id: 'm2', role: 'user', parts: [{ type: 'text', text: 'Audit concurrency' }] }],
        }),
      }),
      { requestContext: createTestContext() },
    )) as Response;
    expect(deepLockedRes.status).toBe(403);

    // 4c) Free plan auto-classified Tier 3 -> automatically capped server-side to Tier 2 (2 credits)
    fetchMock
      .mockResolvedValueOnce(buildClassifierJsonResponse('{"tier": 3}', 'deepseek-flash'))
      .mockResolvedValueOnce(buildOpenAISseResponse(['Architecture draft complete']));

    const cappedRes = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev', Cookie: 'sb-orixproj-auth-token=free-jwt' },
        body: JSON.stringify({
          chatMode: 'build',
          agentMode: false,
          messages: [{ id: 'm3', role: 'user', parts: [{ type: 'text', text: 'Build multi-tenant PostgreSQL RLS and Stripe billing architecture' }] }],
        }),
      }),
      { requestContext: createTestContext() },
    )) as Response;

    expect(cappedRes.status).toBe(200);
    const cappedSse = await cappedRes.text();
    expect(cappedSse).toContain('"tier":2');
    expect(cappedSse).toContain('"tierCredits":2');
    expect(cappedSse).toContain('"routingSource":"free_tier_cap"');
    expect(billing.balance).toBe(48);

    // 4d) Pro plan allows Tier 3 (5 credits) with Tier 3 thinking when configured
    resetGatewayStateForTesting();
    activeAuthUser = proUser;
    billing.planTier = 'pro';
    billing.balance = 100;
    billing.rpcCalls.length = 0;
    fetchMock.mockReset();
    fetchMock
      .mockResolvedValueOnce(buildClassifierJsonResponse('{"tier": 3}', 'deepseek-flash'))
      .mockResolvedValueOnce(buildOpenAISseResponse(['Pro Tier 3 architecture output'], { model: 'deepseek-flash' }));

    const proRes = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev', Cookie: 'sb-orixproj-auth-token=pro-jwt' },
        body: JSON.stringify({
          chatMode: 'build',
          agentMode: false,
          messages: [{ id: 'm4', role: 'user', parts: [{ type: 'text', text: 'Design a full-stack PostgreSQL migration and Stripe checkout flow' }] }],
        }),
      }),
      { requestContext: createTestContext({ ORIX_TIER_3_DEEPSEEK_THINKING: 'enabled' }) },
    )) as Response;

    expect(proRes.status).toBe(200);
    const proSse = await proRes.text();
    expect(proSse).toContain('"tier":3');
    expect(proSse).toContain('"tierCredits":5');
    expect(billing.balance).toBe(95);

    const genPayload = JSON.parse(String(fetchMock.mock.calls[1][1]?.body)) as { thinking?: { type?: string } };
    expect(genPayload.thinking).toEqual({ type: 'enabled' });

    // 4e) Per-plan rate limits: Free (3/min, 15/hr) vs Pro (10/min, 120/hr)
    resetGatewayStateForTesting();
    expect(getPlanRateLimits('free')).toEqual({ rpm: 3, rph: 15 });
    expect(getPlanRateLimits('pro')).toEqual({ rpm: 10, rph: 120 });

    await consumePlanRateLimit('usr_rate_free', '/api/chat', undefined, 'free');
    await consumePlanRateLimit('usr_rate_free', '/api/chat', undefined, 'free');
    await consumePlanRateLimit('usr_rate_free', '/api/chat', undefined, 'free');
    await expect(consumePlanRateLimit('usr_rate_free', '/api/chat', undefined, 'free')).rejects.toMatchObject({
      status: 429,
    });

    for (let i = 0; i < 10; i++) {
      await consumePlanRateLimit('usr_rate_pro', '/api/chat', undefined, 'pro');
    }
    await expect(consumePlanRateLimit('usr_rate_pro', '/api/chat', undefined, 'pro')).rejects.toMatchObject({
      status: 429,
    });
  });

  it('5. returns HTTP 402 before generation LLM call when credit balance cannot cover the resolved tier cost', async () => {
    const billing: MockBillingState = { planTier: 'free', balance: 1.5, rpcCalls: [], auditInserts: [] };
    setupMockSupabase(billing);

    const { queryRoute } = createStaticHandler([{ path: '/api/chat', action: chatRoute.action }]);

    // Balance 1.5 < Tier 2 cost (2) -> 402 without calling generation provider
    const insufficientTier2Res = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev', Cookie: 'sb-orixproj-auth-token=free-jwt' },
        body: JSON.stringify({
          chatMode: 'build',
          requestedTier: 2,
          messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Create calculator' }] }],
        }),
      }),
      { requestContext: createTestContext() },
    )) as Response;

    expect(insufficientTier2Res.status).toBe(402);
    const body402 = (await insufficientTier2Res.json()) as { code: string; upgradeRequired: boolean };
    expect(body402.code).toBe('insufficient_credits');
    expect(body402.upgradeRequired).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();

    // Same balance (1.5) CAN cover Tier 1 (1 credit) -> succeeds and leaves 0.5
    fetchMock.mockResolvedValueOnce(buildOpenAISseResponse(['Quick explanation']));
    const tier1Res = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev', Cookie: 'sb-orixproj-auth-token=free-jwt' },
        body: JSON.stringify({
          chatMode: 'discuss',
          messages: [{ id: 'm2', role: 'user', parts: [{ type: 'text', text: 'Explain closures' }] }],
        }),
      }),
      { requestContext: createTestContext() },
    )) as Response;
    expect(tier1Res.status).toBe(200);
    await tier1Res.text();
    expect(billing.balance).toBe(0.5);

    // Remaining 0.5 < Tier 1 cost (1) -> next Tier 1 request returns 402
    const exhaustedRes = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev', Cookie: 'sb-orixproj-auth-token=free-jwt' },
        body: JSON.stringify({
          chatMode: 'discuss',
          messages: [{ id: 'm3', role: 'user', parts: [{ type: 'text', text: 'Hi again' }] }],
        }),
      }),
      { requestContext: createTestContext() },
    )) as Response;
    expect(exhaustedRes.status).toBe(402);
  });

  it('6. never double-charges on retries, length continuations, or duplicate settle(), and refunds via cancel_credit_reservation on zero-output failures', async () => {
    const billing: MockBillingState = { planTier: 'free', balance: 50, rpcCalls: [], auditInserts: [] };
    setupMockSupabase(billing);

    // 6a) Mid-generation 500 error recovery retry (single reservation + single settlement of 2 credits)
    fetchMock
      .mockResolvedValueOnce(
        buildToolCallSseResponse([
          {
            id: 'call_plan_retry',
            name: 'agent_plan',
            arguments: {
              goal: 'Test recovery billing',
              steps: ['Plan', 'Write Card.tsx'],
              criteria: [{ id: 'card', description: 'Card file created' }],
              requiresPreview: false,
            },
          },
        ]),
      )
      .mockResolvedValueOnce(Response.json({ error: { message: 'Transient DeepSeek 500' } }, { status: 500 }))
      .mockResolvedValueOnce(
        buildToolCallSseResponse([
          {
            id: 'call_write_retry',
            name: 'project_write_file',
            arguments: { path: 'src/Card.tsx', content: 'export const Card = () => null;\n' },
          },
        ]),
      );

    const { queryRoute } = createStaticHandler([{ path: '/api/chat', action: chatRoute.action }]);
    const resRetry = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev', Cookie: 'sb-orixproj-auth-token=free-jwt' },
        body: JSON.stringify({
          chatMode: 'build',
          agentMode: true,
          requestedTier: 2,
          messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Create card' }] }],
        }),
      }),
      { requestContext: createTestContext() },
    )) as Response;

    expect(resRetry.status).toBe(200);
    await resRetry.text();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(billing.rpcCalls.filter((c) => c.fn === 'reserve_credits')).toHaveLength(1);
    expect(billing.rpcCalls.filter((c) => c.fn === 'settle_credit_reservation')).toHaveLength(1);
    expect(billing.rpcCalls.filter((c) => c.fn === 'cancel_credit_reservation')).toHaveLength(0);
    expect(billing.balance).toBe(48);

    // 6b) Repeated settle() on CreditReservationSession settles strictly once
    const directSession = await createCreditReservationSession({
      userId: freeUser.id,
      endpoint: '/api/chat',
      tier: 3,
      fixedCreditCost: 5,
      idempotencyKey: 'idem_no_double_settle',
      context: createTestContext(),
    });
    directSession.addUsage({ inputTokens: 200, outputTokens: 50, totalTokens: 250 });
    await Promise.all([directSession.settle(200), directSession.settle(200), directSession.settle(200)]);
    expect(billing.rpcCalls.filter((c) => c.args.p_idempotency_key === 'idem_no_double_settle')).toHaveLength(1);
    expect(billing.rpcCalls.filter((c) => c.fn === 'settle_credit_reservation')).toHaveLength(2); // +1 from this session
    expect(billing.balance).toBe(43);

    // 6c) FinishReason: length continuation settles once at completion without double-charging
    billing.rpcCalls.length = 0;
    fetchMock.mockReset();
    fetchMock
      .mockResolvedValueOnce(buildOpenAISseResponse(['Part 1 '], { finishReason: 'length' }))
      .mockResolvedValueOnce(buildOpenAISseResponse(['Part 2'], { finishReason: 'stop' }));

    const resContinue = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev', Cookie: 'sb-orixproj-auth-token=free-jwt' },
        body: JSON.stringify({
          chatMode: 'build',
          agentMode: false,
          messages: [{ id: 'u2', role: 'user', parts: [{ type: 'text', text: 'Summarize docs' }] }],
        }),
      }),
      { requestContext: createTestContext({ ORIX_FREE_RPM: '20' }) },
    )) as Response;
    expect(resContinue.status).toBe(200);
    const continueSse = await resContinue.text();
    expect(continueSse).toContain('Part 1 ');
    expect(continueSse).toContain('Part 2');
    expect(billing.rpcCalls.filter((c) => c.fn === 'reserve_credits')).toHaveLength(1);
    expect(billing.rpcCalls.filter((c) => c.fn === 'settle_credit_reservation')).toHaveLength(1);
    expect(billing.balance).toBe(42);

    // 6d) Zero-output upstream failure cancels reservation (no credit lost)
    billing.rpcCalls.length = 0;
    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(Response.json({ error: { message: 'Invalid API Key' } }, { status: 401 }));

    const resFail = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev', Cookie: 'sb-orixproj-auth-token=free-jwt' },
        body: JSON.stringify({
          chatMode: 'discuss',
          messages: [{ id: 'u3', role: 'user', parts: [{ type: 'text', text: 'Hi' }] }],
        }),
      }),
      { requestContext: createTestContext({ ORIX_FREE_RPM: '20' }) },
    )) as Response;
    expect(resFail.status).toBe(200);
    await resFail.text();
    expect(billing.rpcCalls.filter((c) => c.fn === 'cancel_credit_reservation')).toHaveLength(1);
    expect(billing.rpcCalls.filter((c) => c.fn === 'settle_credit_reservation')).toHaveLength(0);
  });
});
