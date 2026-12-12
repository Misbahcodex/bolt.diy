import fs from 'node:fs';
import path from 'node:path';
import type { User } from '@supabase/supabase-js';
import { createStaticHandler, RouterContextProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetGatewayStateForTesting } from '~/lib/.server/ai-gateway';
import * as autopilotModule from '~/lib/.server/ai-gateway/autopilot';
import * as billingModule from '~/lib/.server/billing';
import * as adminModule from '~/lib/.server/supabase/admin';
import { createSupabaseCookieAdapter } from '~/lib/.server/supabase/cookies';
import * as serverModule from '~/lib/.server/supabase/server';
import * as chatRoute from '~/routes/api.chat';

const DEEPSEEK_KEY = 'sk-deepseek-turn-test';

const freeUser: User = {
  id: 'usr_turn_free_1111',
  app_metadata: {},
  user_metadata: { full_name: 'Turn Free User' },
  aud: 'authenticated',
  created_at: '2026-12-01T00:00:00.000Z',
  email: 'turn-free@orix.studio',
  email_confirmed_at: '2026-12-01T00:01:00.000Z',
};

const otherUser: User = {
  id: 'usr_turn_other_2222',
  app_metadata: {},
  user_metadata: { full_name: 'Turn Other User' },
  aud: 'authenticated',
  created_at: '2026-12-01T00:00:00.000Z',
  email: 'turn-other@orix.studio',
  email_confirmed_at: '2026-12-01T00:01:00.000Z',
};

interface MockTurnRow {
  turn_id: string;
  user_id: string;
  tier: 1 | 2 | 3;
  credits_charged: number;
  continuation_count: number;
  total_input_tokens: number;
  total_output_tokens: number;
  status: 'active' | 'completed' | 'budget_exceeded' | 'failed';
  created_at: string;
  expires_at: string;
}

interface MockTurnDbState {
  balances: Record<string, number>;
  planTiers: Record<string, 'free' | 'pro' | 'enterprise'>;
  turns: Map<string, MockTurnRow>;
  rpcCalls: Array<{ fn: string; args: Record<string, unknown> }>;
  auditInserts: Array<Record<string, unknown>>;
}

function createTestContext(envOverrides: Record<string, string | undefined> = {}) {
  return Object.assign(new RouterContextProvider(), {
    clientAddress: '127.0.0.1',
    cloudflare: {
      env: {
        SUPABASE_URL: 'https://orixproj.supabase.co',
        SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.anon-turn-test',
        SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_turn_test_key',
        ORIX_ENFORCE_CREDITS: 'true',
        DEEPSEEK_API_KEY: DEEPSEEK_KEY,
        ...envOverrides,
      },
    },
  });
}

function buildSseTextResponse(
  text = 'Done.',
  usage = { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140, prompt_cache_hit_tokens: 0 },
  finishReason: 'stop' | 'length' | 'tool_calls' = 'stop',
): Response {
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({
            id: 'chatcmpl-turn',
            object: 'chat.completion.chunk',
            model: 'deepseek-flash',
            choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }],
          })}\n\n`,
        ),
      );
      controller.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({
            id: 'chatcmpl-turn',
            object: 'chat.completion.chunk',
            model: 'deepseek-flash',
            choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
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

function buildSseToolCallResponse(
  toolCall: { id: string; name: string; arguments: string },
  usage = { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140, prompt_cache_hit_tokens: 0 },
): Response {
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({
            id: 'chatcmpl-turn-tool',
            object: 'chat.completion.chunk',
            model: 'deepseek-flash',
            choices: [
              {
                index: 0,
                delta: {
                  role: 'assistant',
                  tool_calls: [
                    {
                      index: 0,
                      id: toolCall.id,
                      type: 'function',
                      function: { name: toolCall.name, arguments: toolCall.arguments },
                    },
                  ],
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
            id: 'chatcmpl-turn-tool',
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

function buildClassifierResponse(tier: 1 | 2 | 3 = 2): Response {
  return Response.json(
    {
      id: 'chatcmpl-clf',
      object: 'chat.completion',
      model: 'deepseek-flash',
      choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify({ tier }) }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 45, completion_tokens: 8, total_tokens: 53 },
    },
    { status: 200 },
  );
}

function parseTurnEventsFromSse(sseText: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [];

  for (const line of sseText.split('\n')) {
    if (!line.startsWith('data: ')) {
      continue;
    }

    const raw = line.slice(6).trim();

    if (!raw || raw === '[DONE]') {
      continue;
    }

    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;

      if (parsed.type === 'data-turn' && parsed.data && typeof parsed.data === 'object') {
        events.push(parsed.data as Record<string, unknown>);
      }
    } catch {
      // ignore
    }
  }

  return events;
}

function setupMockTurnDb(state: MockTurnDbState) {
  let seq = 0;

  const reservedAmounts = new Map<string, number>();

  vi.spyOn(adminModule, 'createServiceRoleSupabaseClient').mockReturnValue({
    from: (table: string) => {
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: (_col: string, uid: string) => ({
              maybeSingle: async () => ({ data: { plan_tier: state.planTiers[uid] ?? 'free' }, error: null }),
            }),
          }),
        };
      }

      if (table === 'credit_accounts') {
        return {
          select: () => ({
            eq: (_col: string, uid: string) => ({
              maybeSingle: async () => ({
                data: { id: `acc_${uid}`, balance: state.balances[uid] ?? 0, reserved_balance: 0 },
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

      if (table === 'chat_turns') {
        return {
          select: () => ({
            eq: (_col: string, tid: string) => ({
              maybeSingle: async () => ({ data: state.turns.get(tid) ?? null, error: null }),
            }),
          }),
        };
      }

      return { insert: async () => ({ data: null, error: null }) };
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      state.rpcCalls.push({ fn, args });

      if (fn === 'reserve_credits') {
        const uid = String(args.p_user_id);
        const amount = Number(args.p_amount ?? 0);
        const current = state.balances[uid] ?? 0;

        if (current < amount) {
          return { data: null, error: { message: 'Insufficient credits' } };
        }

        state.balances[uid] = Number((current - amount).toFixed(4));

        const reservationId = `res_${++seq}`;
        reservedAmounts.set(reservationId, amount);

        return {
          data: {
            status: 'success',
            reservation_id: reservationId,
            account_id: `acc_${uid}`,
            user_id: uid,
            amount_reserved: amount,
            available_balance: state.balances[uid],
            reserved_balance: amount,
            expires_at: '2026-12-30T00:00:00.000Z',
          },
          error: null,
        };
      }

      if (fn === 'settle_credit_reservation') {
        const uid = String(args.p_user_id);
        const actual = Number(args.p_actual_usage ?? 0);
        const resId = String(args.p_reservation_id ?? '');
        const reserved = reservedAmounts.get(resId) ?? actual;
        const refunded = Math.max(0, Number((reserved - actual).toFixed(4)));
        reservedAmounts.delete(resId);

        if (refunded > 0) {
          state.balances[uid] = Number(((state.balances[uid] ?? 0) + refunded).toFixed(4));
        }

        return {
          data: {
            status: 'settled',
            reservation_id: args.p_reservation_id,
            amount_reserved: reserved,
            amount_settled: actual,
            amount_refunded: refunded,
            available_balance: state.balances[uid] ?? 0,
            reserved_balance: 0,
          },
          error: null,
        };
      }

      if (fn === 'cancel_credit_reservation') {
        const uid = String(args.p_user_id);
        const resId = String(args.p_reservation_id ?? '');
        const reserved = reservedAmounts.get(resId) ?? 0;
        reservedAmounts.delete(resId);
        state.balances[uid] = Number(((state.balances[uid] ?? 0) + reserved).toFixed(4));

        return {
          data: {
            status: 'cancelled',
            reservation_id: args.p_reservation_id,
            amount_reserved: reserved,
            amount_refunded: reserved,
            available_balance: state.balances[uid] ?? 0,
            reserved_balance: 0,
          },
          error: null,
        };
      }

      if (fn === 'create_chat_turn') {
        const id = `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;

        const row: MockTurnRow = {
          turn_id: id,
          user_id: String(args.p_user_id),
          tier: Number(args.p_tier) as 1 | 2 | 3,
          credits_charged: Number(args.p_credits_charged ?? 0),
          continuation_count: 0,
          total_input_tokens: 0,
          total_output_tokens: 0,
          status: 'active',
          created_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + Number(args.p_ttl_minutes ?? 30) * 60_000).toISOString(),
        };
        state.turns.set(id, row);

        return { data: { ...row }, error: null };
      }

      if (fn === 'claim_chat_turn_continuation') {
        const row = state.turns.get(String(args.p_turn_id));
        const maxCont = Number(args.p_max_continuations ?? 40);

        if (
          !row ||
          row.user_id !== String(args.p_user_id) ||
          row.status !== 'active' ||
          new Date(row.expires_at).getTime() <= Date.now() ||
          row.continuation_count >= maxCont
        ) {
          return { data: null, error: null };
        }

        // Atomic increment in single-threaded JS event loop models row lock serialization
        row.continuation_count += 1;

        return { data: { ...row }, error: null };
      }

      if (fn === 'mark_chat_turn_budget_exceeded') {
        const row = state.turns.get(String(args.p_turn_id));
        const maxCont = Number(args.p_max_continuations ?? 40);
        const maxTok = Number(args.p_max_tokens ?? 500_000);

        if (!row || row.user_id !== String(args.p_user_id) || new Date(row.expires_at).getTime() <= Date.now()) {
          return { data: null, error: null };
        }

        const totalTokens = row.total_input_tokens + row.total_output_tokens;

        if (
          row.status === 'budget_exceeded' ||
          (row.status === 'active' && (row.continuation_count >= maxCont || totalTokens >= maxTok))
        ) {
          row.status = 'budget_exceeded';
          return { data: { ...row }, error: null };
        }

        return { data: null, error: null };
      }

      if (fn === 'add_chat_turn_usage') {
        const row = state.turns.get(String(args.p_turn_id));

        if (!row || row.user_id !== String(args.p_user_id)) {
          return { data: null, error: null };
        }

        row.total_input_tokens += Math.max(0, Number(args.p_input_tokens ?? 0));
        row.total_output_tokens += Math.max(0, Number(args.p_output_tokens ?? 0));

        const maxTok = Number(args.p_max_tokens ?? 500_000);
        const terminalStatus = args.p_terminal_status as MockTurnRow['status'] | null | undefined;

        if (terminalStatus) {
          row.status = terminalStatus;
        } else if (row.total_input_tokens + row.total_output_tokens >= maxTok) {
          row.status = 'budget_exceeded';
        }

        return { data: { ...row }, error: null };
      }

      return { data: null, error: { message: `Unexpected RPC ${fn}` } };
    },
  } as never);
}

describe('Server-tracked chat_turns: rate limits, single-turn billing, classifier gate, and budgets', () => {
  const fetchMock = vi.fn<typeof fetch>();
  const { queryRoute } = createStaticHandler([{ path: '/api/chat', action: chatRoute.action }]);

  beforeEach(() => {
    resetGatewayStateForTesting();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);

    vi.spyOn(serverModule, 'createServerSupabaseClient').mockImplementation((request: Request) => {
      const cookieAdapter = createSupabaseCookieAdapter(request);

      return {
        supabase: {
          auth: {
            getUser: async () => {
              const cookies = (await cookieAdapter.cookies.getAll()) ?? [];
              const token = cookies.find((c) => c.name === 'sb-orixproj-auth-token')?.value;

              if (token === 'free-jwt') {
                return { data: { user: freeUser }, error: null };
              }

              if (token === 'other-jwt') {
                return { data: { user: otherUser }, error: null };
              }

              return { data: { user: null }, error: { message: 'Unauthorized', status: 401 } };
            },
          },
        } as never,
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

  async function postChat(body: Record<string, unknown>, jwt = 'free-jwt', envOverrides: Record<string, string> = {}) {
    return (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: `sb-orixproj-auth-token=${jwt}`,
        },
        body: JSON.stringify(body),
      }),
      { requestContext: createTestContext(envOverrides) },
    )) as Response;
  }

  it('1. Free user: 1 prompt + 10 continuations with a valid turnId -> no 429, credits charged exactly ONCE, audit logs record turn_id', async () => {
    const db: MockTurnDbState = {
      balances: { [freeUser.id]: 100 },
      planTiers: { [freeUser.id]: 'free' },
      turns: new Map(),
      rpcCalls: [],
      auditInserts: [],
    };
    setupMockTurnDb(db);

    const resolveSpy = vi.spyOn(autopilotModule, 'resolveAutoPilotRoute');

    // Call 1: classifier (tier 2) + initial generation (tool_calls keeps turn active across continuations)
    fetchMock.mockResolvedValueOnce(buildClassifierResponse(2));
    fetchMock.mockResolvedValueOnce(
      buildSseToolCallResponse({
        id: 'call_step_0',
        name: 'project_write_file',
        arguments: JSON.stringify({ path: 'index.html', content: '<h1>Step 0</h1>' }),
      }),
    );

    for (let i = 0; i < 10; i++) {
      fetchMock.mockResolvedValueOnce(
        i < 9
          ? buildSseToolCallResponse({
              id: `call_step_${i + 1}`,
              name: 'project_write_file',
              arguments: JSON.stringify({ path: `src/step${i + 1}.ts`, content: `export const s = ${i + 1};` }),
            })
          : buildSseTextResponse('Step 10 complete.'),
      );
    }

    const initialRes = await postChat({
      chatMode: 'build',
      agentMode: false,
      messages: [
        {
          id: 'u1',
          role: 'user',
          parts: [{ type: 'text', text: 'Build a clean portfolio site with gallery and dark mode' }],
        },
      ],
    });
    expect(initialRes.status).toBe(200);

    const initialSse = await initialRes.text();
    const turnEvents = parseTurnEventsFromSse(initialSse);
    expect(turnEvents.length).toBeGreaterThanOrEqual(1);

    const turnId = String(turnEvents[0].turnId);
    expect(turnId).toMatch(/^[0-9a-f-]{36}$/i);

    for (let i = 0; i < 10; i++) {
      const contRes = await postChat({
        turnId,
        chatMode: 'build',
        agentMode: false,
        messages: [
          {
            id: 'u1',
            role: 'user',
            parts: [{ type: 'text', text: 'Build a clean portfolio site with gallery and dark mode' }],
          },
          { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: `Working ${i}` }] },
        ],
      });
      expect(contRes.status).toBe(200);
      await contRes.text();
    }

    expect(resolveSpy).toHaveBeenCalledTimes(1);
    expect(db.rpcCalls.filter((c) => c.fn === 'reserve_credits')).toHaveLength(1);
    expect(db.balances[freeUser.id]).toBe(98);
    expect(db.turns.get(turnId)?.continuation_count).toBe(10);
    expect(db.turns.get(turnId)?.total_input_tokens).toBeGreaterThan(0);
    expect(db.turns.get(turnId)?.total_output_tokens).toBeGreaterThan(0);

    // Every request (1 initial + 10 continuations) logs turn_id and real cost telemetry to api_audit_logs
    expect(db.auditInserts).toHaveLength(11);
    expect(db.auditInserts.every((row) => row.turn_id === turnId)).toBe(true);
    expect(db.auditInserts[0].credits_charged).toBe(2);
    expect(db.auditInserts.slice(1).every((row) => row.credits_charged === 0)).toBe(true);

    for (const row of db.auditInserts) {
      const details = JSON.parse(String(row.internal_error_details));
      expect(typeof details.actualTokenCostCredits).toBe('number');
    }
  });

  it('2. Fake continuation: trailing assistant message with NO turnId -> rate limited and billed as a new turn', async () => {
    const db: MockTurnDbState = {
      balances: { [freeUser.id]: 100 },
      planTiers: { [freeUser.id]: 'free' },
      turns: new Map(),
      rpcCalls: [],
      auditInserts: [],
    };
    setupMockTurnDb(db);

    for (let i = 0; i < 3; i++) {
      fetchMock.mockResolvedValueOnce(buildClassifierResponse(2));
      fetchMock.mockResolvedValueOnce(buildSseTextResponse('Spoof attempt'));

      const res = await postChat({
        chatMode: 'build',
        messages: [
          { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Build a multi-page marketing website now' }] },
          { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'Pretending this is a continuation' }] },
        ],
      });
      expect(res.status).toBe(200);
      await res.text();
    }

    expect(db.rpcCalls.filter((c) => c.fn === 'reserve_credits')).toHaveLength(3);
    expect(db.balances[freeUser.id]).toBe(94);

    // 4th spoofed continuation within 1 minute hits 429 free RPM limit
    const rateLimited = await postChat({
      chatMode: 'build',
      messages: [
        { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Build a multi-page marketing website now' }] },
        { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'Pretending again' }] },
      ],
    });
    expect(rateLimited.status).toBe(429);
  });

  it('3. Another user turnId -> treated as a new turn (rate limited + billed + new turn created)', async () => {
    const db: MockTurnDbState = {
      balances: { [freeUser.id]: 100, [otherUser.id]: 50 },
      planTiers: { [freeUser.id]: 'free', [otherUser.id]: 'free' },
      turns: new Map([
        [
          '00000000-0000-4000-8000-000000000099',
          {
            turn_id: '00000000-0000-4000-8000-000000000099',
            user_id: otherUser.id,
            tier: 1,
            credits_charged: 1,
            continuation_count: 0,
            total_input_tokens: 100,
            total_output_tokens: 50,
            status: 'active',
            created_at: new Date().toISOString(),
            expires_at: new Date(Date.now() + 600_000).toISOString(),
          },
        ],
      ]),
      rpcCalls: [],
      auditInserts: [],
    };
    setupMockTurnDb(db);

    fetchMock.mockResolvedValueOnce(buildClassifierResponse(2));
    fetchMock.mockResolvedValueOnce(buildSseTextResponse('New turn for caller'));

    const res = await postChat({
      turnId: '00000000-0000-4000-8000-000000000099',
      chatMode: 'build',
      messages: [
        { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Build an interactive dashboard application' }] },
      ],
    });
    expect(res.status).toBe(200);

    const sse = await res.text();
    const events = parseTurnEventsFromSse(sse);
    expect(events[0].turnId).not.toBe('00000000-0000-4000-8000-000000000099');
    expect(db.rpcCalls.filter((c) => c.fn === 'reserve_credits')).toHaveLength(1);
    expect(db.balances[freeUser.id]).toBe(98);
    expect(db.turns.get('00000000-0000-4000-8000-000000000099')?.continuation_count).toBe(0);
  });

  it('4. Expired turnId -> treated as a new turn', async () => {
    const expiredId = '00000000-0000-4000-8000-000000000088';

    const db: MockTurnDbState = {
      balances: { [freeUser.id]: 100 },
      planTiers: { [freeUser.id]: 'free' },
      turns: new Map([
        [
          expiredId,
          {
            turn_id: expiredId,
            user_id: freeUser.id,
            tier: 1,
            credits_charged: 1,
            continuation_count: 1,
            total_input_tokens: 100,
            total_output_tokens: 50,
            status: 'active',
            created_at: new Date(Date.now() - 3_600_000).toISOString(),
            expires_at: new Date(Date.now() - 10_000).toISOString(),
          },
        ],
      ]),
      rpcCalls: [],
      auditInserts: [],
    };
    setupMockTurnDb(db);

    fetchMock.mockResolvedValueOnce(buildClassifierResponse(2));
    fetchMock.mockResolvedValueOnce(buildSseTextResponse('Started fresh turn'));

    const res = await postChat({
      turnId: expiredId,
      chatMode: 'build',
      messages: [
        { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Build a real-time weather planner application' }] },
        { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'Previous response' }] },
      ],
    });
    expect(res.status).toBe(200);

    const sse = await res.text();
    const events = parseTurnEventsFromSse(sse);
    expect(events[0].turnId).not.toBe(expiredId);
    expect(db.rpcCalls.filter((c) => c.fn === 'reserve_credits')).toHaveLength(1);
    expect(db.balances[freeUser.id]).toBe(98);
  });

  it('5. Continuation #41 -> status budget_exceeded, turn stops without calling LLM or charging credits, user sees message', async () => {
    const turnId = '00000000-0000-4000-8000-000000000041';

    const db: MockTurnDbState = {
      balances: { [freeUser.id]: 98 },
      planTiers: { [freeUser.id]: 'free' },
      turns: new Map([
        [
          turnId,
          {
            turn_id: turnId,
            user_id: freeUser.id,
            tier: 2,
            credits_charged: 2,
            continuation_count: 40,
            total_input_tokens: 50_000,
            total_output_tokens: 10_000,
            status: 'active',
            created_at: new Date().toISOString(),
            expires_at: new Date(Date.now() + 600_000).toISOString(),
          },
        ],
      ]),
      rpcCalls: [],
      auditInserts: [],
    };
    setupMockTurnDb(db);

    const res = await postChat({
      turnId,
      chatMode: 'build',
      messages: [
        { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Build site' }] },
        { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'Step 40' }] },
      ],
    });

    expect(res.status).toBe(200);

    const sse = await res.text();
    expect(sse).toContain("This build reached its step limit. Send 'continue' to keep going.");
    expect(db.turns.get(turnId)?.status).toBe('budget_exceeded');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(db.rpcCalls.filter((c) => c.fn === 'reserve_credits')).toHaveLength(0);
    expect(db.balances[freeUser.id]).toBe(98);
  });

  it('6. Token budget exceeded -> status budget_exceeded, turn stops, user sees message', async () => {
    const turnId = '00000000-0000-4000-8000-000000000066';

    const db: MockTurnDbState = {
      balances: { [freeUser.id]: 98 },
      planTiers: { [freeUser.id]: 'free' },
      turns: new Map([
        [
          turnId,
          {
            turn_id: turnId,
            user_id: freeUser.id,
            tier: 2,
            credits_charged: 2,
            continuation_count: 3,
            total_input_tokens: 9_000,
            total_output_tokens: 2_000,
            status: 'active',
            created_at: new Date().toISOString(),
            expires_at: new Date(Date.now() + 600_000).toISOString(),
          },
        ],
      ]),
      rpcCalls: [],
      auditInserts: [],
    };
    setupMockTurnDb(db);

    const res = await postChat(
      {
        turnId,
        chatMode: 'build',
        messages: [
          { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Build site' }] },
          { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'Step 3' }] },
        ],
      },
      'free-jwt',
      { ORIX_MAX_TOKENS_PER_TURN: '10000' },
    );

    expect(res.status).toBe(200);

    const sse = await res.text();
    expect(sse).toContain("This build reached its step limit. Send 'continue' to keep going.");
    expect(db.turns.get(turnId)?.status).toBe('budget_exceeded');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(db.rpcCalls.filter((c) => c.fn === 'reserve_credits')).toHaveLength(0);
  });

  it('7. Continuation never calls the classifier, even when the original prompt had Tier-3 keywords', async () => {
    const turnId = '00000000-0000-4000-8000-000000000077';

    const db: MockTurnDbState = {
      balances: { [freeUser.id]: 98 },
      planTiers: { [freeUser.id]: 'free' },
      turns: new Map([
        [
          turnId,
          {
            turn_id: turnId,
            user_id: freeUser.id,
            tier: 2,
            credits_charged: 2,
            continuation_count: 1,
            total_input_tokens: 100,
            total_output_tokens: 40,
            status: 'active',
            created_at: new Date().toISOString(),
            expires_at: new Date(Date.now() + 600_000).toISOString(),
          },
        ],
      ]),
      rpcCalls: [],
      auditInserts: [],
    };
    setupMockTurnDb(db);

    const resolveSpy = vi.spyOn(autopilotModule, 'resolveAutoPilotRoute');
    fetchMock.mockResolvedValueOnce(buildSseTextResponse('Continued without classifier'));

    const res = await postChat({
      turnId,
      chatMode: 'build',
      messages: [
        {
          id: 'u1',
          role: 'user',
          parts: [
            { type: 'text', text: 'Build PostgreSQL RLS authentication with Stripe billing and OAuth architecture' },
          ],
        },
        { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'Step 1' }] },
      ],
    });
    expect(res.status).toBe(200);
    await res.text();
    expect(resolveSpy).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('8. Continuation of a Tier 1 turn reuses Tier 1 (not forced to Tier 2)', async () => {
    const turnId = '00000000-0000-4000-8000-000000000011';

    const db: MockTurnDbState = {
      balances: { [freeUser.id]: 99 },
      planTiers: { [freeUser.id]: 'free' },
      turns: new Map([
        [
          turnId,
          {
            turn_id: turnId,
            user_id: freeUser.id,
            tier: 1,
            credits_charged: 1,
            continuation_count: 0,
            total_input_tokens: 80,
            total_output_tokens: 20,
            status: 'active',
            created_at: new Date().toISOString(),
            expires_at: new Date(Date.now() + 600_000).toISOString(),
          },
        ],
      ]),
      rpcCalls: [],
      auditInserts: [],
    };
    setupMockTurnDb(db);

    fetchMock.mockResolvedValueOnce(buildSseTextResponse('Tier 1 continuation'));

    const res = await postChat({
      turnId,
      chatMode: 'build',
      messages: [
        { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Build an interactive pricing page with toggle' }] },
        { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'Reading file...' }] },
      ],
    });
    expect(res.status).toBe(200);

    const sse = await res.text();
    expect(sse).toContain('"tier":1');
    expect(sse).not.toContain('"tier":2');
  });

  it('9. 0-credit user -> 402 immediately and classifier is called zero times', async () => {
    const db: MockTurnDbState = {
      balances: { [freeUser.id]: 0 },
      planTiers: { [freeUser.id]: 'free' },
      turns: new Map(),
      rpcCalls: [],
      auditInserts: [],
    };
    setupMockTurnDb(db);

    const resolveSpy = vi.spyOn(autopilotModule, 'resolveAutoPilotRoute');

    const res = await postChat({
      chatMode: 'build',
      messages: [
        {
          id: 'u1',
          role: 'user',
          parts: [{ type: 'text', text: 'Build a full CRM application with PostgreSQL and Stripe billing' }],
        },
      ],
    });
    expect(res.status).toBe(402);
    expect(resolveSpy).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('10. Two continuations sent concurrently with the same turnId increment continuation_count atomically without race', async () => {
    const turnId = '00000000-0000-4000-8000-000000000055';

    const db: MockTurnDbState = {
      balances: { [freeUser.id]: 98 },
      planTiers: { [freeUser.id]: 'free' },
      turns: new Map([
        [
          turnId,
          {
            turn_id: turnId,
            user_id: freeUser.id,
            tier: 2,
            credits_charged: 2,
            continuation_count: 0,
            total_input_tokens: 100,
            total_output_tokens: 40,
            status: 'active',
            created_at: new Date().toISOString(),
            expires_at: new Date(Date.now() + 600_000).toISOString(),
          },
        ],
      ]),
      rpcCalls: [],
      auditInserts: [],
    };
    setupMockTurnDb(db);

    fetchMock
      .mockResolvedValueOnce(buildSseTextResponse('Concurrent 1', undefined, 'tool_calls'))
      .mockResolvedValueOnce(buildSseTextResponse('Concurrent 2', undefined, 'tool_calls'));

    const payload = {
      turnId,
      chatMode: 'build',
      messages: [
        { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Build site' }] },
        { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'Working' }] },
      ],
    };

    const [res1, res2] = await Promise.all([postChat(payload), postChat(payload)]);
    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    await Promise.all([res1.text(), res2.text()]);

    expect(db.turns.get(turnId)?.continuation_count).toBe(2);

    // At count 39 with limit 40, two concurrent claims yield exactly one continuation and one budget_exceeded stop
    const edgeTurnId = '00000000-0000-4000-8000-000000000040';
    db.turns.set(edgeTurnId, {
      turn_id: edgeTurnId,
      user_id: freeUser.id,
      tier: 2,
      credits_charged: 2,
      continuation_count: 39,
      total_input_tokens: 100,
      total_output_tokens: 40,
      status: 'active',
      created_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 600_000).toISOString(),
    });
    fetchMock.mockResolvedValueOnce(buildSseTextResponse('Slot 40 wins', undefined, 'tool_calls'));

    const edgePayload = { ...payload, turnId: edgeTurnId };
    const [e1, e2] = await Promise.all([postChat(edgePayload), postChat(edgePayload)]);
    const [t1, t2] = await Promise.all([e1.text(), e2.text()]);
    const combined = [t1, t2];

    expect(combined.some((txt) => txt.includes('Slot 40 wins'))).toBe(true);
    expect(
      combined.some((txt) => txt.includes("This build reached its step limit. Send 'continue' to keep going.")),
    ).toBe(true);
    expect(db.turns.get(edgeTurnId)?.continuation_count).toBe(40);
    expect(db.turns.get(edgeTurnId)?.status).toBe('budget_exceeded');
  });

  it('migration SQL defines chat_turns table, atomic service_role-only RPCs, RLS, and api_audit_logs.turn_id', () => {
    const migrationPath = path.resolve(process.cwd(), 'supabase/migrations/20261208000002_chat_turns.sql');
    expect(fs.existsSync(migrationPath)).toBe(true);

    const sql = fs.readFileSync(migrationPath, 'utf8');

    expect(sql).toContain('CREATE TABLE public.chat_turns');
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('CREATE POLICY "chat_turns_select_own"');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.claim_chat_turn_continuation');
    expect(sql).toContain("IF v_jwt_role IS DISTINCT FROM 'service_role' THEN");
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.claim_chat_turn_continuation');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS turn_id UUID');
    expect(billingModule.DEFAULT_MAX_CONTINUATIONS_PER_TURN).toBe(40);
  });

  it('fails clearly with 503 database_migration_required and refunds credits when create_chat_turn RPC is missing on DB', async () => {
    const db: MockTurnDbState = {
      balances: { [freeUser.id]: 100 },
      planTiers: { [freeUser.id]: 'free' },
      turns: new Map(),
      rpcCalls: [],
      auditInserts: [],
    };
    setupMockTurnDb(db);

    // Override create_chat_turn to simulate hosted DB missing migration 20261208000002
    const origSpy = vi.mocked(adminModule.createServiceRoleSupabaseClient);
    const baseClient = origSpy.getMockImplementation()?.();
    const wrappedClient = createMockMissingCreateTurnClient(db);
    origSpy.mockReturnValue(wrappedClient as never);
    void baseClient;

    fetchMock.mockResolvedValueOnce(buildClassifierResponse(2));

    const res = await postChat({
      chatMode: 'build',
      messages: [
        { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Build a full landing page with animations' }] },
      ],
    });

    expect(res.status).toBe(503);

    const body = (await res.json()) as { code?: string; message?: string };
    expect(body.code).toBe('database_migration_required');
    expect(body.message).toMatch(/migrations/i);
    expect(db.rpcCalls.filter((c) => c.fn === 'cancel_credit_reservation')).toHaveLength(1);
  });

  it('allows up to 3 response segments on length cutoff and refuses a 4th', async () => {
    const db: MockTurnDbState = {
      balances: { [freeUser.id]: 100 },
      planTiers: { [freeUser.id]: 'free' },
      turns: new Map(),
      rpcCalls: [],
      auditInserts: [],
    };
    setupMockTurnDb(db);

    // 3 segments succeed (segment 1 length -> segment 2 length -> segment 3 stop); discuss prompt hits pre-filter (no classifier call)
    fetchMock
      .mockResolvedValueOnce(
        buildSseTextResponse(
          'Seg 1 ',
          { prompt_tokens: 50, completion_tokens: 20, total_tokens: 70, prompt_cache_hit_tokens: 0 },
          'length',
        ),
      )
      .mockResolvedValueOnce(
        buildSseTextResponse(
          'Seg 2 ',
          { prompt_tokens: 60, completion_tokens: 20, total_tokens: 80, prompt_cache_hit_tokens: 0 },
          'length',
        ),
      )
      .mockResolvedValueOnce(
        buildSseTextResponse(
          'Seg 3.',
          { prompt_tokens: 70, completion_tokens: 15, total_tokens: 85, prompt_cache_hit_tokens: 0 },
          'stop',
        ),
      );

    const res3 = await postChat({
      chatMode: 'discuss',
      messages: [{ id: 'u-seg3', role: 'user', parts: [{ type: 'text', text: 'Write long guide' }] }],
    });
    expect(res3.status).toBe(200);

    const sse3 = await res3.text();
    expect(sse3).toContain('Seg 1 ');
    expect(sse3).toContain('Seg 2 ');
    expect(sse3).toContain('Seg 3.');
    expect(sse3).not.toContain('"type":"error"');
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // 4th length segment fails cleanly at cap 3
    fetchMock.mockReset();
    fetchMock
      .mockResolvedValueOnce(
        buildSseTextResponse(
          'S1 ',
          { prompt_tokens: 40, completion_tokens: 10, total_tokens: 50, prompt_cache_hit_tokens: 0 },
          'length',
        ),
      )
      .mockResolvedValueOnce(
        buildSseTextResponse(
          'S2 ',
          { prompt_tokens: 40, completion_tokens: 10, total_tokens: 50, prompt_cache_hit_tokens: 0 },
          'length',
        ),
      )
      .mockResolvedValueOnce(
        buildSseTextResponse(
          'S3 ',
          { prompt_tokens: 40, completion_tokens: 10, total_tokens: 50, prompt_cache_hit_tokens: 0 },
          'length',
        ),
      );

    const res4 = await postChat({
      chatMode: 'discuss',
      messages: [{ id: 'u-seg4', role: 'user', parts: [{ type: 'text', text: 'Too long guide' }] }],
    });

    const sse4 = await res4.text();
    expect(sse4).toContain('"type":"error"');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('refuses a length continuation when MAX_TOKENS_PER_TURN would be exceeded and marks turn budget_exceeded', async () => {
    const db: MockTurnDbState = {
      balances: { [freeUser.id]: 100 },
      planTiers: { [freeUser.id]: 'free' },
      turns: new Map(),
      rpcCalls: [],
      auditInserts: [],
    };
    setupMockTurnDb(db);

    fetchMock
      .mockResolvedValueOnce(buildClassifierResponse(2))
      .mockResolvedValueOnce(
        buildSseTextResponse(
          'Large partial chunk ',
          { prompt_tokens: 450, completion_tokens: 150, total_tokens: 600, prompt_cache_hit_tokens: 0 },
          'length',
        ),
      );

    const res = await postChat(
      {
        chatMode: 'build',
        messages: [{ id: 'u-len-budget', role: 'user', parts: [{ type: 'text', text: 'Build a giant app' }] }],
      },
      'free-jwt',
      { ORIX_MAX_TOKENS_PER_TURN: '500' },
    );

    expect(res.status).toBe(200);

    const sse = await res.text();
    expect(sse).toContain("This build reached its step limit. Send 'continue' to keep going.");
    expect(fetchMock).toHaveBeenCalledTimes(2); // Classifier + initial segment only; no length continuation

    const turnRow = [...db.turns.values()][0];
    expect(turnRow?.status).toBe('budget_exceeded');
    expect(turnRow?.total_input_tokens).toBe(450 + 45);
    expect(turnRow?.total_output_tokens).toBe(150 + 8);
  });

  it('preserves length-segment usage in chat_turns and audit logs when a later segment fails', async () => {
    const db: MockTurnDbState = {
      balances: { [freeUser.id]: 100 },
      planTiers: { [freeUser.id]: 'free' },
      turns: new Map(),
      rpcCalls: [],
      auditInserts: [],
    };
    setupMockTurnDb(db);

    fetchMock
      .mockResolvedValueOnce(buildClassifierResponse(2))
      .mockResolvedValueOnce(
        buildSseTextResponse(
          'Segment 1 ok ',
          { prompt_tokens: 300, completion_tokens: 90, total_tokens: 390, prompt_cache_hit_tokens: 0 },
          'length',
        ),
      )
      .mockResolvedValueOnce(Response.json({ error: { message: 'Upstream failure' } }, { status: 500 }))
      .mockResolvedValueOnce(Response.json({ error: { message: 'Upstream failure retry' } }, { status: 500 }));

    const res = await postChat({
      chatMode: 'build',
      messages: [{ id: 'u-len-err', role: 'user', parts: [{ type: 'text', text: 'Build app with failure' }] }],
    });

    const sse = await res.text();
    expect(sse).toContain('"type":"error"');

    const turnRow = [...db.turns.values()][0];
    expect(turnRow?.status).toBe('failed');
    expect(turnRow?.total_input_tokens).toBe(300 + 45);
    expect(turnRow?.total_output_tokens).toBe(90 + 8);
    expect(db.auditInserts.some((row) => row.prompt_tokens === 345 && row.completion_tokens === 98)).toBe(true);
  });

  it('normal stop (finishReason stop) marks chat_turns.status = completed and emits data-turn completed', async () => {
    const db: MockTurnDbState = {
      balances: { [freeUser.id]: 100 },
      planTiers: { [freeUser.id]: 'free' },
      turns: new Map(),
      rpcCalls: [],
      auditInserts: [],
    };
    setupMockTurnDb(db);

    fetchMock.mockResolvedValueOnce(buildClassifierResponse(2));
    fetchMock.mockResolvedValueOnce(buildSseTextResponse('All done!'));

    const res = await postChat({
      chatMode: 'build',
      agentMode: false,
      messages: [
        { id: 'u-stop', role: 'user', parts: [{ type: 'text', text: 'Build a simple marketing landing page' }] },
      ],
    });
    expect(res.status).toBe(200);

    const sse = await res.text();
    const events = parseTurnEventsFromSse(sse);
    expect(events.some((event) => event.status === 'completed')).toBe(true);

    const turnId = String(events[0].turnId);
    expect(db.turns.get(turnId)?.status).toBe('completed');
  });

  it('tool-calls end (finishReason tool-calls) leaves chat_turns.status = active so continuation succeeds', async () => {
    const db: MockTurnDbState = {
      balances: { [freeUser.id]: 100 },
      planTiers: { [freeUser.id]: 'free' },
      turns: new Map(),
      rpcCalls: [],
      auditInserts: [],
    };
    setupMockTurnDb(db);

    fetchMock
      .mockResolvedValueOnce(buildClassifierResponse(2))
      .mockResolvedValueOnce(
        buildSseToolCallResponse({
          id: 'call_write_active',
          name: 'project_write_file',
          arguments: JSON.stringify({ path: 'index.html', content: '<h1>Hi</h1>' }),
        }),
      )
      .mockResolvedValueOnce(buildSseTextResponse('Finished building the page.'));

    const initialRes = await postChat({
      chatMode: 'build',
      agentMode: false,
      messages: [
        { id: 'u-tc', role: 'user', parts: [{ type: 'text', text: 'Create a custom interactive portfolio page' }] },
      ],
    });
    expect(initialRes.status).toBe(200);

    const initialSse = await initialRes.text();
    const initialEvents = parseTurnEventsFromSse(initialSse);
    const turnId = String(initialEvents[0].turnId);

    // Must remain active after ending on client tool calls
    expect(db.turns.get(turnId)?.status).toBe('active');
    expect(initialEvents.some((event) => event.status === 'completed')).toBe(false);

    // Subsequent continuation claims the active turn with zero extra charges, then normal stop marks completed
    const contRes = await postChat({
      turnId,
      chatMode: 'build',
      agentMode: false,
      messages: [
        { id: 'u-tc', role: 'user', parts: [{ type: 'text', text: 'Create a custom interactive portfolio page' }] },
        {
          id: 'a-tc',
          role: 'assistant',
          parts: [
            {
              type: 'tool-project_write_file',
              toolCallId: 'call_write_active',
              state: 'output-available',
              input: { path: 'index.html', content: '<h1>Hi</h1>' },
              output: { written: true },
            },
          ],
        },
      ],
    });
    expect(contRes.status).toBe(200);
    await contRes.text();

    expect(db.rpcCalls.filter((c) => c.fn === 'reserve_credits')).toHaveLength(1);
    expect(db.balances[freeUser.id]).toBe(98);
    expect(db.turns.get(turnId)?.continuation_count).toBe(1);
    expect(db.turns.get(turnId)?.status).toBe('completed');
  });

  it('stream error marks chat_turns.status = failed', async () => {
    const db: MockTurnDbState = {
      balances: { [freeUser.id]: 100 },
      planTiers: { [freeUser.id]: 'free' },
      turns: new Map(),
      rpcCalls: [],
      auditInserts: [],
    };
    setupMockTurnDb(db);

    fetchMock
      .mockResolvedValueOnce(buildClassifierResponse(2))
      .mockResolvedValueOnce(Response.json({ error: { message: 'Provider failure' } }, { status: 500 }))
      .mockResolvedValueOnce(Response.json({ error: { message: 'Provider failure retry' } }, { status: 500 }));

    const res = await postChat({
      chatMode: 'build',
      agentMode: false,
      messages: [{ id: 'u-err', role: 'user', parts: [{ type: 'text', text: 'Build a SaaS landing page' }] }],
    });

    const sse = await res.text();
    expect(sse).toContain('"type":"error"');

    const turnRow = [...db.turns.values()][0];
    expect(turnRow?.status).toBe('failed');
  });

  it('abort after streamed output settles credits once and marks chat_turns.status = completed; abort before output marks failed', async () => {
    const db: MockTurnDbState = {
      balances: { [freeUser.id]: 100 },
      planTiers: { [freeUser.id]: 'free' },
      turns: new Map(),
      rpcCalls: [],
      auditInserts: [],
    };
    setupMockTurnDb(db);

    const encoder = new TextEncoder();

    let streamController!: ReadableStreamDefaultController<Uint8Array>;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
      },
    });

    const abortController = new AbortController();

    fetchMock.mockResolvedValueOnce(buildClassifierResponse(2));
    fetchMock.mockImplementationOnce(async () => {
      setTimeout(() => {
        streamController.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              id: 'chatcmpl-abort-turn',
              object: 'chat.completion.chunk',
              model: 'deepseek-flash',
              choices: [{ index: 0, delta: { role: 'assistant', content: 'Partial output...' }, finish_reason: null }],
            })}\n\n`,
          ),
        );
      }, 5);

      return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
    });

    const waitUntilPromises: Array<Promise<unknown>> = [];
    const context = createTestContext();
    (context.cloudflare as unknown as Record<string, unknown>).ctx = {
      waitUntil: (promise: Promise<unknown>) => {
        waitUntilPromises.push(promise);
      },
      passThroughOnException: () => undefined,
    };

    const res = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: 'sb-orixproj-auth-token=free-jwt',
        },
        signal: abortController.signal,
        body: JSON.stringify({
          chatMode: 'build',
          agentMode: false,
          messages: [
            { id: 'u-abort', role: 'user', parts: [{ type: 'text', text: 'Build an animated portfolio site' }] },
          ],
        }),
      }),
      { requestContext: context },
    )) as Response;

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();

    let acc = '';

    while (true) {
      const { done, value } = await reader.read();

      if (value) {
        acc += decoder.decode(value, { stream: true });

        if (acc.includes('Partial output...')) {
          void reader.cancel().catch(() => undefined);
          break;
        }
      }

      if (done) {
        break;
      }
    }

    abortController.abort();
    await Promise.allSettled(waitUntilPromises);

    expect(db.rpcCalls.filter((c) => c.fn === 'settle_credit_reservation')).toHaveLength(1);
    expect(db.rpcCalls.filter((c) => c.fn === 'cancel_credit_reservation')).toHaveLength(0);
    expect(db.balances[freeUser.id]).toBe(98);

    const turnRow = [...db.turns.values()][0];
    expect(turnRow?.status).toBe('completed');

    // Abort BEFORE any output refunds credits and marks the turn failed
    const abortBefore = new AbortController();
    fetchMock.mockResolvedValueOnce(buildClassifierResponse(2));
    fetchMock.mockImplementationOnce(async () => {
      setTimeout(() => abortBefore.abort(), 5);
      return new Response(new ReadableStream<Uint8Array>(), {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
      });
    });

    const waitUntilBefore: Array<Promise<unknown>> = [];
    const ctxBefore = createTestContext();
    (ctxBefore.cloudflare as unknown as Record<string, unknown>).ctx = {
      waitUntil: (promise: Promise<unknown>) => {
        waitUntilBefore.push(promise);
      },
      passThroughOnException: () => undefined,
    };

    const resBefore = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: 'sb-orixproj-auth-token=free-jwt',
        },
        signal: abortBefore.signal,
        body: JSON.stringify({
          chatMode: 'build',
          agentMode: false,
          messages: [{ id: 'u-abort-early', role: 'user', parts: [{ type: 'text', text: 'Build a landing page' }] }],
        }),
      }),
      { requestContext: ctxBefore },
    )) as Response;
    await resBefore.text();
    await Promise.allSettled(waitUntilBefore);

    expect(db.rpcCalls.filter((c) => c.fn === 'cancel_credit_reservation')).toHaveLength(1);
    expect(db.balances[freeUser.id]).toBe(98);

    const secondTurn = [...db.turns.values()][1];
    expect(secondTurn?.status).toBe('failed');
  });

  it('completed turn rejects a subsequent continuation claim and treats a late retry as a new turn', async () => {
    const db: MockTurnDbState = {
      balances: { [freeUser.id]: 100 },
      planTiers: { [freeUser.id]: 'free' },
      turns: new Map(),
      rpcCalls: [],
      auditInserts: [],
    };
    setupMockTurnDb(db);

    fetchMock
      .mockResolvedValueOnce(buildClassifierResponse(2))
      .mockResolvedValueOnce(buildSseTextResponse('First turn finished.'))
      .mockResolvedValueOnce(buildClassifierResponse(2))
      .mockResolvedValueOnce(buildSseTextResponse('Late retry billed as new turn.'));

    const firstRes = await postChat({
      chatMode: 'build',
      agentMode: false,
      messages: [{ id: 'u-done-1', role: 'user', parts: [{ type: 'text', text: 'Build a responsive landing page' }] }],
    });
    expect(firstRes.status).toBe(200);

    const firstEvents = parseTurnEventsFromSse(await firstRes.text());
    const completedTurnId = String(firstEvents[0].turnId);
    expect(db.turns.get(completedTurnId)?.status).toBe('completed');

    // A later request sending the completed turnId must be rejected by claim_chat_turn_continuation and billed as a new turn
    const lateRetryRes = await postChat({
      turnId: completedTurnId,
      chatMode: 'build',
      agentMode: false,
      messages: [
        { id: 'u-done-1', role: 'user', parts: [{ type: 'text', text: 'Build a responsive landing page' }] },
        { id: 'a-done-1', role: 'assistant', parts: [{ type: 'text', text: 'First turn finished.' }] },
      ],
    });
    expect(lateRetryRes.status).toBe(200);

    const retryEvents = parseTurnEventsFromSse(await lateRetryRes.text());
    const newTurnId = String(retryEvents[0].turnId);

    expect(newTurnId).not.toBe(completedTurnId);
    expect(db.turns.get(completedTurnId)?.continuation_count).toBe(0);
    expect(db.rpcCalls.filter((c) => c.fn === 'reserve_credits')).toHaveLength(2);
    expect(db.balances[freeUser.id]).toBe(96);
  });

  it('agent-mode prose stop with unmet completion keeps turn active so nudge claims turnId with zero extra charge, then completes on finish', async () => {
    const db: MockTurnDbState = {
      balances: { [freeUser.id]: 100 },
      planTiers: { [freeUser.id]: 'free' },
      turns: new Map(),
      rpcCalls: [],
      auditInserts: [],
    };
    setupMockTurnDb(db);

    const plan = {
      goal: 'Coffee landing page',
      steps: ['Create index.html', 'Verify'],
      criteria: [{ id: 'ui', description: 'Page renders cleanly' }],
      requiresPreview: false,
    };

    const initialUserMsg = {
      id: 'u-agent-nudge',
      role: 'user',
      parts: [{ type: 'text', text: 'Build a static landing page for a coffee shop' }],
    };

    fetchMock
      // 1. Classifier (Tier 2)
      .mockResolvedValueOnce(buildClassifierResponse(2))
      // 2. Request 1 Step 1: agent_plan (server tool)
      .mockResolvedValueOnce(
        buildSseToolCallResponse({
          id: 'call_plan_nudge',
          name: 'agent_plan',
          arguments: JSON.stringify(plan),
        }),
      )
      // 3. Request 1 Step 2: model stops on prose prematurely without writing index.html
      .mockResolvedValueOnce(buildSseTextResponse('I will now create your coffee shop landing page.'))
      // 4. Request 2 (nudge continuation) Step 1: writes index.html (client tool)
      .mockResolvedValueOnce(
        buildSseToolCallResponse({
          id: 'call_write_nudge',
          name: 'project_write_file',
          arguments: JSON.stringify({ path: 'index.html', content: '<h1>ORIX Coffee</h1>' }),
        }),
      )
      // 5. Request 3 (tool-result continuation) Step 1: agent_complete (server tool)
      .mockResolvedValueOnce(
        buildSseToolCallResponse({
          id: 'call_complete_nudge',
          name: 'agent_complete',
          arguments: JSON.stringify({
            outcome: 'complete',
            summary: 'Built ORIX Coffee static site',
            criteria: [{ id: 'ui' }],
          }),
        }),
      )
      // 6. Request 3 Step 2: final prose summary
      .mockResolvedValueOnce(buildSseTextResponse('Coffee shop website is ready!'));

    const res1 = await postChat(
      {
        chatMode: 'build',
        agentMode: true,
        messages: [initialUserMsg],
      },
      'free-jwt',
      { ORIX_DEEPSEEK_THINKING: 'enabled' },
    );
    expect(res1.status).toBe(200);

    const events1 = parseTurnEventsFromSse(await res1.text());
    const turnId = String(events1[0].turnId);

    // Unmet completion on prose stop MUST stay active and NOT emit completed
    expect(db.turns.get(turnId)?.status).toBe('active');
    expect(events1.some((event) => event.status === 'completed')).toBe(false);

    // Nudge continuation arrives with turnId
    const res2 = await postChat({
      turnId,
      chatMode: 'build',
      agentMode: true,
      messages: [
        initialUserMsg,
        {
          id: 'a-nudge-1',
          role: 'assistant',
          parts: [
            { type: 'step-start' },
            {
              type: 'tool-agent_plan',
              toolCallId: 'call_plan_nudge',
              state: 'output-available',
              input: plan,
              output: { plan },
            },
            { type: 'step-start' },
            { type: 'text', text: 'I will now create your coffee shop landing page.' },
          ],
        },
      ],
    });
    expect(res2.status).toBe(200);
    await res2.text();

    // Still active after emitting client tool call project_write_file
    expect(db.turns.get(turnId)?.status).toBe('active');
    expect(db.turns.get(turnId)?.continuation_count).toBe(1);
    expect(db.rpcCalls.filter((c) => c.fn === 'reserve_credits')).toHaveLength(1);
    expect(db.balances[freeUser.id]).toBe(98);

    // Final tool-result continuation calls agent_complete -> final prose -> marks completed
    const res3 = await postChat({
      turnId,
      chatMode: 'build',
      agentMode: true,
      files: {
        '/home/project/index.html': { type: 'file', content: '<h1>ORIX Coffee</h1>' },
      },
      messages: [
        initialUserMsg,
        {
          id: 'a-nudge-1',
          role: 'assistant',
          parts: [
            { type: 'step-start' },
            {
              type: 'tool-agent_plan',
              toolCallId: 'call_plan_nudge',
              state: 'output-available',
              input: plan,
              output: { plan },
            },
            { type: 'step-start' },
            { type: 'text', text: 'I will now create your coffee shop landing page.' },
            { type: 'step-start' },
            {
              type: 'tool-project_write_file',
              toolCallId: 'call_write_nudge',
              state: 'output-available',
              input: { path: 'index.html', content: '<h1>ORIX Coffee</h1>' },
              output: { path: 'index.html', written: true, changed: true },
            },
          ],
        },
      ],
    });
    expect(res3.status).toBe(200);

    const events3 = parseTurnEventsFromSse(await res3.text());
    expect(events3.some((event) => event.status === 'completed')).toBe(true);
    expect(db.turns.get(turnId)?.status).toBe('completed');
    expect(db.turns.get(turnId)?.continuation_count).toBe(2);
    expect(db.rpcCalls.filter((c) => c.fn === 'reserve_credits')).toHaveLength(1);
    expect(db.balances[freeUser.id]).toBe(98);
    expect(db.auditInserts.reduce((sum, row) => sum + Number(row.credits_charged ?? 0), 0)).toBe(2);
  });

  it('nudges exhausted (exceeding MAX_NUDGES_PER_TURN) marks chat_turns.status = completed even if unmet', async () => {
    const db: MockTurnDbState = {
      balances: { [freeUser.id]: 100 },
      planTiers: { [freeUser.id]: 'free' },
      turns: new Map(),
      rpcCalls: [],
      auditInserts: [],
    };
    setupMockTurnDb(db);

    const turnId = '00000000-0000-4000-8000-000000000333';
    db.turns.set(turnId, {
      turn_id: turnId,
      user_id: freeUser.id,
      tier: 2,
      credits_charged: 2,
      continuation_count: 3,
      total_input_tokens: 120,
      total_output_tokens: 40,
      status: 'active',
      created_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 600_000).toISOString(),
    });

    const plan = {
      goal: 'Coffee shop',
      steps: ['Write index.html'],
      criteria: [{ id: 'ui', description: 'Renders' }],
      requiresPreview: false,
    };

    // Nudge 3 ends with prose again -> total prose steps after stream = 4 (> MAX_NUDGES_PER_TURN = 3)
    fetchMock.mockResolvedValueOnce(buildSseTextResponse('Still explaining without calling tools.'));

    const res = await postChat(
      {
        turnId,
        chatMode: 'build',
        agentMode: true,
        messages: [
          { id: 'u-exh', role: 'user', parts: [{ type: 'text', text: 'Build a coffee shop site' }] },
          {
            id: 'a-exh',
            role: 'assistant',
            parts: [
              { type: 'step-start' },
              { type: 'tool-agent_plan', toolCallId: 'c1', state: 'output-available', input: plan, output: { plan } },
              { type: 'step-start' },
              { type: 'text', text: 'Prose 1' },
              { type: 'step-start' },
              { type: 'text', text: 'Prose 2' },
              { type: 'step-start' },
              { type: 'text', text: 'Prose 3' },
            ],
          },
        ],
      },
      'free-jwt',
      { ORIX_DEEPSEEK_THINKING: 'enabled' },
    );
    expect(res.status).toBe(200);

    const events = parseTurnEventsFromSse(await res.text());
    expect(events.some((event) => event.status === 'completed')).toBe(true);
    expect(db.turns.get(turnId)?.status).toBe('completed');
  });

  it('Discuss mode normal stop marks chat_turns.status = completed immediately', async () => {
    const db: MockTurnDbState = {
      balances: { [freeUser.id]: 100 },
      planTiers: { [freeUser.id]: 'free' },
      turns: new Map(),
      rpcCalls: [],
      auditInserts: [],
    };
    setupMockTurnDb(db);

    fetchMock.mockResolvedValueOnce(buildSseTextResponse('Here is the architectural answer.'));

    const res = await postChat({
      chatMode: 'discuss',
      agentMode: true,
      messages: [{ id: 'u-disc', role: 'user', parts: [{ type: 'text', text: 'Explain React Server Components' }] }],
    });
    expect(res.status).toBe(200);

    const events = parseTurnEventsFromSse(await res.text());
    expect(events.some((event) => event.status === 'completed')).toBe(true);

    const turnId = String(events[0].turnId);
    expect(db.turns.get(turnId)?.status).toBe('completed');
  });
});

function createMockMissingCreateTurnClient(state: MockTurnDbState) {
  return {
    from: (table: string) => {
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: (_col: string, uid: string) => ({
              maybeSingle: async () => ({ data: { plan_tier: state.planTiers[uid] ?? 'free' }, error: null }),
            }),
          }),
        };
      }

      if (table === 'credit_accounts') {
        return {
          select: () => ({
            eq: (_col: string, uid: string) => ({
              maybeSingle: async () => ({
                data: { id: `acc_${uid}`, balance: state.balances[uid] ?? 0, reserved_balance: 0 },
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

      return {};
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      state.rpcCalls.push({ fn, args });

      if (fn === 'create_chat_turn') {
        return {
          data: null,
          error: {
            code: 'PGRST202',
            message: 'Could not find the function public.create_chat_turn in the schema cache',
          },
        };
      }

      if (fn === 'reserve_credits') {
        return {
          data: {
            status: 'success',
            reservation_id: 'res_missing_rpc_1',
            account_id: 'acc_1',
            user_id: args.p_user_id,
            amount_reserved: args.p_amount,
            available_balance: 98,
            reserved_balance: args.p_amount,
            expires_at: '2026-12-30T00:00:00.000Z',
          },
          error: null,
        };
      }

      if (fn === 'cancel_credit_reservation') {
        return {
          data: { status: 'cancelled', reservation_id: args.p_reservation_id, amount_reserved: 2, amount_refunded: 2 },
          error: null,
        };
      }

      return { data: null, error: null };
    },
  };
}
