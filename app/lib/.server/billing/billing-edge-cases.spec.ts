import type { User } from '@supabase/supabase-js';
import { createStaticHandler, RouterContextProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetGatewayStateForTesting } from '~/lib/.server/ai-gateway';
import { runInBackground } from '~/lib/.server/api/background';
import { chatRequestSchema } from '~/lib/.server/api/schemas';
import * as billingModule from '~/lib/.server/billing';
import { resetMissingCacheFieldWarningForTests } from '~/lib/.server/billing/pricing';
import * as adminModule from '~/lib/.server/supabase/admin';
import { createSupabaseCookieAdapter } from '~/lib/.server/supabase/cookies';
import * as serverModule from '~/lib/.server/supabase/server';
import * as chatRoute from '~/routes/api.chat';
import * as enhancerRoute from '~/routes/api.enhancer';
import * as llmCallRoute from '~/routes/api.llmcall';

const testUser: User = {
  id: 'usr_billing_edge_1111',
  app_metadata: {},
  user_metadata: { full_name: 'Edge Tester' },
  aud: 'authenticated',
  created_at: '2026-12-01T00:00:00.000Z',
  email: 'edge@orix.studio',
  email_confirmed_at: '2026-12-01T00:01:00.000Z',
};

interface MockBillingState {
  planTier: 'free' | 'pro';
  balance: number;
  reserved: number;
  reservations: Map<string, { amount: number; status: string; settled: number }>;
  rpcCalls: Array<{ fn: string; args: Record<string, unknown> }>;
  auditInserts: Array<Record<string, unknown>>;
  creditTxInserts: Array<Record<string, unknown>>;
  rateLimits: Map<string, number>;
  failRateLimit?: boolean;
  turns: Map<string, Record<string, unknown>>;
}

function makeMockBillingState(planTier: 'free' | 'pro' = 'free'): MockBillingState {
  return {
    planTier,
    balance: 100,
    reserved: 0,
    reservations: new Map(),
    rpcCalls: [],
    auditInserts: [],
    creditTxInserts: [],
    rateLimits: new Map(),
    turns: new Map(),
  };
}

function setupMockSupabase(state: MockBillingState, onRpcAfter?: (fn: string, args: Record<string, unknown>) => void) {
  let seq = 1;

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
                data: {
                  id: 'acc_edge_1',
                  user_id: testUser.id,
                  balance: state.balance,
                  reserved_balance: state.reserved,
                },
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

      if (table === 'credit_transactions') {
        return {
          insert: async (row: Record<string, unknown>) => {
            state.creditTxInserts.push(row);
            return { data: null, error: null };
          },
        };
      }

      return { insert: async () => ({ data: null, error: null }) };
    },
    rpc: async (fn: string, args: Record<string, unknown> = {}) => {
      state.rpcCalls.push({ fn, args });

      if (fn === 'consume_rate_limit') {
        if (state.failRateLimit) {
          return { data: null, error: { message: 'rate limit DB down' } };
        }

        const key = String(args.p_key ?? '');
        const limit = Number(args.p_limit ?? 1);
        const windowSec = Number(args.p_window_seconds ?? 60);
        const nextCount = (state.rateLimits.get(key) ?? 0) + 1;
        state.rateLimits.set(key, nextCount);

        const allowed = nextCount <= limit;

        return {
          data: [
            {
              allowed,
              remaining: allowed ? Math.max(0, limit - nextCount) : 0,
              retry_after_seconds: allowed ? 0 : windowSec,
            },
          ],
          error: null,
        };
      }

      if (fn === 'sweep_expired_credit_reservations') {
        return {
          data: {
            status: 'ok',
            swept_count: 0,
            amount_refunded: 0,
            available_balance: state.balance,
            reserved_balance: state.reserved,
          },
          error: null,
        };
      }

      if (fn === 'reserve_credits') {
        const amount = Number(args.p_amount ?? 0);

        if (state.balance < amount) {
          return { data: null, error: { message: 'Insufficient credits' } };
        }

        const reservationId = `res_edge_${seq++}`;
        state.balance -= amount;
        state.reserved += amount;
        state.reservations.set(reservationId, { amount, status: 'pending', settled: 0 });

        return {
          data: {
            status: 'success',
            reservation_id: reservationId,
            account_id: args.p_account_id,
            user_id: args.p_user_id,
            amount_reserved: amount,
            available_balance: state.balance,
            reserved_balance: state.reserved,
            expires_at: new Date(Date.now() + 20 * 60_000).toISOString(),
          },
          error: null,
        };
      }

      if (fn === 'settle_credit_reservation') {
        const reservationId = String(args.p_reservation_id);
        const rec = state.reservations.get(reservationId);
        const actual = Number(args.p_actual_usage ?? 0);

        if (!rec) {
          return { data: null, error: { message: 'Reservation not found' } };
        }

        rec.status = 'settled';
        rec.settled = actual;
        state.reserved -= rec.amount;
        state.balance += rec.amount - actual;

        return {
          data: {
            status: 'success',
            reservation_id: reservationId,
            amount_reserved: rec.amount,
            amount_settled: actual,
            amount_refunded: rec.amount - actual,
            available_balance: state.balance,
            reserved_balance: state.reserved,
          },
          error: null,
        };
      }

      if (fn === 'cancel_credit_reservation') {
        const reservationId = String(args.p_reservation_id);
        const rec = state.reservations.get(reservationId);

        if (!rec) {
          return { data: null, error: { message: 'Reservation not found' } };
        }

        rec.status = 'cancelled';
        state.reserved -= rec.amount;
        state.balance += rec.amount;

        return {
          data: {
            status: 'cancelled',
            reservation_id: reservationId,
            amount_reserved: rec.amount,
            amount_refunded: rec.amount,
            available_balance: state.balance,
            reserved_balance: state.reserved,
          },
          error: null,
        };
      }

      if (fn === 'create_chat_turn') {
        const turnId = `00000000-0000-4000-8000-00000000010${seq++}`;

        const row = {
          turn_id: turnId,
          user_id: args.p_user_id,
          tier: args.p_tier,
          credits_charged: args.p_credits_charged,
          continuation_count: 0,
          total_input_tokens: 0,
          total_output_tokens: 0,
          total_cache_hit_tokens: 0,
          total_cache_miss_tokens: 0,
          status: 'active',
          created_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
        };
        state.turns.set(turnId, row);
        onRpcAfter?.(fn, args);

        return { data: row, error: null };
      }

      if (fn === 'claim_chat_turn_continuation') {
        const row = state.turns.get(String(args.p_turn_id));

        if (!row || row.user_id !== args.p_user_id || row.status !== 'active') {
          return { data: null, error: null };
        }

        row.continuation_count = Number(row.continuation_count ?? 0) + 1;

        return { data: row, error: null };
      }

      if (fn === 'add_chat_turn_usage') {
        const row = state.turns.get(String(args.p_turn_id));

        if (!row) {
          return { data: null, error: null };
        }

        row.total_input_tokens = Number(row.total_input_tokens ?? 0) + Number(args.p_input_tokens ?? 0);
        row.total_output_tokens = Number(row.total_output_tokens ?? 0) + Number(args.p_output_tokens ?? 0);
        row.total_cache_hit_tokens = Number(row.total_cache_hit_tokens ?? 0) + Number(args.p_cache_hit_tokens ?? 0);
        row.total_cache_miss_tokens = Number(row.total_cache_miss_tokens ?? 0) + Number(args.p_cache_miss_tokens ?? 0);

        if (args.p_terminal_status) {
          row.status = args.p_terminal_status;
        }

        return { data: row, error: null };
      }

      return { data: null, error: null };
    },
  } as never);
}

function createContextWithWaitUntil(extraEnv: Record<string, string> = {}) {
  const waitUntilPromises: Array<Promise<unknown>> = [];

  const ctx = {
    waitUntil: vi.fn((promise: Promise<unknown>) => {
      waitUntilPromises.push(promise);
    }),
    passThroughOnException: vi.fn(),
  };

  const context = Object.assign(new RouterContextProvider(), {
    clientAddress: '127.0.0.1',
    cloudflare: {
      ctx,
      env: {
        SUPABASE_URL: 'https://orixproj.supabase.co',
        SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.anon-test-key',
        DEEPSEEK_API_KEY: 'sk-deepseek-edge-test',
        SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_edge_test_role_key',
        ORIX_ENFORCE_CREDITS: 'true',
        ORIX_AUTOPILOT_CLASSIFIER: 'disabled',
        ...extraEnv,
      },
    },
  });

  return {
    context,
    ctx,
    flushBackground: () => Promise.allSettled(waitUntilPromises),
  };
}

function makeDeepSeekSse(options: {
  text?: string;
  toolCall?: { id: string; name: string; arguments: string };
  finishReason?: string;
  outputTokens?: number;
  inputTokens?: number;
  cacheHitTokens?: number;
  cacheMissTokens?: number;
  midStreamError?: string;
}) {
  const encoder = new TextEncoder();
  const outTok = options.outputTokens ?? (options.text || options.toolCall ? 25 : 0);
  const inTok = options.inputTokens ?? 200;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      if (options.text) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              id: 'chatcmpl-edge',
              object: 'chat.completion.chunk',
              model: 'deepseek-flash',
              choices: [{ index: 0, delta: { role: 'assistant', content: options.text }, finish_reason: null }],
            })}\n\n`,
          ),
        );
      }

      if (options.toolCall) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              id: 'chatcmpl-edge',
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
                        id: options.toolCall.id,
                        type: 'function',
                        function: {
                          name: options.toolCall.name,
                          arguments: options.toolCall.arguments,
                        },
                      },
                    ],
                  },
                  finish_reason: null,
                },
              ],
            })}\n\n`,
          ),
        );
      }

      if (options.midStreamError) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              error: { message: options.midStreamError, type: 'server_error', code: 500 },
            })}\n\n`,
          ),
        );
      } else {
        const hitTok = options.cacheHitTokens ?? 0;
        const missTok = options.cacheMissTokens;
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              id: 'chatcmpl-edge',
              object: 'chat.completion.chunk',
              model: 'deepseek-flash',
              choices: [
                {
                  index: 0,
                  delta: {},
                  finish_reason: options.finishReason ?? (options.toolCall ? 'tool_calls' : 'stop'),
                },
              ],
              usage: {
                prompt_tokens: inTok,
                completion_tokens: outTok,
                prompt_cache_hit_tokens: hitTok,
                ...(missTok !== undefined ? { prompt_cache_miss_tokens: missTok } : {}),
                total_tokens: inTok + outTok,
              },
            })}\n\n`,
          ),
        );
      }

      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
  });
}

function makeJsonCompletion(text: string, usage = { prompt_tokens: 40, completion_tokens: 15, total_tokens: 55 }) {
  return new Response(
    JSON.stringify({
      id: 'chatcmpl-json',
      object: 'chat.completion',
      model: 'deepseek-flash',
      choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
      usage,
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

describe('Billing edge cases: settlement policy, routes, background waitUntil, conversationId, and outage copy', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    resetGatewayStateForTesting();

    vi.spyOn(serverModule, 'createServerSupabaseClient').mockImplementation((request: Request) => {
      const cookieAdapter = createSupabaseCookieAdapter(request);

      return {
        supabase: {
          auth: {
            getUser: async () => ({ data: { user: testUser }, error: null }),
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
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('1. decideTurnSettlement pure decision matrix', () => {
    it('charges only on positive main output with normal/length/post-output abort, and refunds every error/pre-output case', () => {
      const cases: Array<{
        input: {
          mainOutputTokens: number;
          streamedOutputTokens?: number;
          streamedOutputObserved?: boolean;
          endReason: string | null | undefined;
          userAborted: boolean;
        };
        expected: { action: 'settle' | 'cancel'; refundReason?: string };
      }> = [
        { input: { mainOutputTokens: 120, endReason: 'stop', userAborted: false }, expected: { action: 'settle' } },
        { input: { mainOutputTokens: 120, endReason: 'length', userAborted: false }, expected: { action: 'settle' } },
        {
          input: { mainOutputTokens: 120, endReason: 'tool-calls', userAborted: false },
          expected: { action: 'settle' },
        },
        { input: { mainOutputTokens: 42, endReason: 'aborted', userAborted: true }, expected: { action: 'settle' } },
        { input: { mainOutputTokens: 42, endReason: 'stop', userAborted: true }, expected: { action: 'settle' } },
        {
          input: {
            mainOutputTokens: 0,
            streamedOutputTokens: 12,
            streamedOutputObserved: true,
            endReason: 'aborted',
            userAborted: true,
          },
          expected: { action: 'settle' },
        },
        {
          input: {
            mainOutputTokens: 0,
            streamedOutputTokens: 0,
            streamedOutputObserved: true,
            endReason: 'aborted',
            userAborted: true,
          },
          expected: { action: 'settle' },
        },
        {
          input: {
            mainOutputTokens: 0,
            streamedOutputTokens: 0,
            streamedOutputObserved: false,
            endReason: 'aborted',
            userAborted: true,
          },
          expected: { action: 'cancel', refundReason: 'aborted_before_output' },
        },
        {
          input: {
            mainOutputTokens: 0,
            streamedOutputTokens: 18,
            streamedOutputObserved: true,
            endReason: 'error',
            userAborted: false,
          },
          expected: { action: 'cancel', refundReason: 'mid_stream_error' },
        },
        {
          input: { mainOutputTokens: 0, endReason: 'error', userAborted: false },
          expected: { action: 'cancel', refundReason: 'pre_stream_error' },
        },
        {
          input: { mainOutputTokens: 80, endReason: 'error', userAborted: false },
          expected: { action: 'cancel', refundReason: 'mid_stream_error' },
        },
        {
          input: { mainOutputTokens: 80, endReason: 'throw', userAborted: false },
          expected: { action: 'cancel', refundReason: 'request_error' },
        },
        {
          input: { mainOutputTokens: 0, endReason: 'aborted', userAborted: true },
          expected: { action: 'cancel', refundReason: 'aborted_before_output' },
        },
        {
          input: { mainOutputTokens: 0, endReason: 'stop', userAborted: false },
          expected: { action: 'cancel', refundReason: 'zero_main_output' },
        },
      ];

      for (const tc of cases) {
        expect(billingModule.decideTurnSettlement(tc.input)).toEqual(tc.expected);
      }
    });

    it('never charges from createSummary/selectContext telemetry alone when main stream produces 0 output tokens or errors', async () => {
      const db = makeMockBillingState('free');
      setupMockSupabase(db);

      // createSummary + selectContext succeed, then main stream emits finish_reason 'insufficient_system_resource' (AI SDK 'error') with 0 main output tokens
      fetchMock
        .mockResolvedValueOnce(
          makeJsonCompletion('Chat summary text', { prompt_tokens: 150, completion_tokens: 60, total_tokens: 210 }),
        )
        .mockResolvedValueOnce(
          makeJsonCompletion(
            '<updateContextBuffer><includeFile path="/home/project/index.html"/></updateContextBuffer>',
            { prompt_tokens: 180, completion_tokens: 40, total_tokens: 220 },
          ),
        )
        .mockResolvedValueOnce(
          makeDeepSeekSse({ finishReason: 'insufficient_system_resource', inputTokens: 300, outputTokens: 0 }),
        );

      const { context, flushBackground } = createContextWithWaitUntil();
      const { queryRoute } = createStaticHandler([{ path: '/api/chat', action: chatRoute.action }]);

      const res = (await queryRoute(
        new Request('https://orix.dev/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
          body: JSON.stringify({
            chatMode: 'build',
            agentMode: false,
            contextOptimization: true,
            files: { '/home/project/index.html': { type: 'file', content: '<h1>Hello</h1>' } },
            messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Update my landing page copy.' }] }],
          }),
        }),
        { requestContext: context },
      )) as Response;

      await res.text();
      await flushBackground();

      // Context telemetry must be recorded, reservation must be CANCELLED (refunded), and credits_charged must be 0
      expect(db.balance).toBe(100);
      expect(db.reserved).toBe(0);
      expect(db.rpcCalls.filter((c) => c.fn === 'cancel_credit_reservation')).toHaveLength(1);
      expect(db.rpcCalls.filter((c) => c.fn === 'settle_credit_reservation')).toHaveLength(0);
      expect(
        db.auditInserts.some(
          (row) => Boolean(row.refund_reason) && row.credits_charged === 0 && Number(row.prompt_tokens ?? 0) >= 330,
        ),
      ).toBe(true);
    });

    it('refunds mid-stream finishReason error after partial output and abort before output, while settling abort after output', async () => {
      const db = makeMockBillingState('pro');
      setupMockSupabase(db);

      const { queryRoute } = createStaticHandler([{ path: '/api/chat', action: chatRoute.action }]);

      // Case A: Mid-stream DeepSeek finish_reason 'insufficient_system_resource' after 50 output tokens -> CANCELLED with mid_stream_error
      fetchMock.mockResolvedValueOnce(
        makeDeepSeekSse({
          text: 'Partial broken',
          finishReason: 'insufficient_system_resource',
          inputTokens: 200,
          outputTokens: 50,
        }),
      );

      const errCtx = createContextWithWaitUntil();

      const errRes = (await queryRoute(
        new Request('https://orix.dev/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
          body: JSON.stringify({
            chatMode: 'discuss',
            messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Explain CSS grid' }] }],
          }),
        }),
        { requestContext: errCtx.context },
      )) as Response;
      await errRes.text();
      await errCtx.flushBackground();
      expect(db.balance).toBe(100);
      expect(db.auditInserts.at(-1)?.refund_reason).toBe('mid_stream_error');

      // Case A2: Mid-stream SSE error chunk after partial output -> also CANCELLED (refunded)
      fetchMock.mockResolvedValueOnce(
        makeDeepSeekSse({
          text: 'Partial stream chunk',
          midStreamError: 'Upstream stream dropped',
          inputTokens: 200,
          outputTokens: 30,
        }),
      );

      const midChunkCtx = createContextWithWaitUntil();

      const midChunkRes = (await queryRoute(
        new Request('https://orix.dev/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
          body: JSON.stringify({
            chatMode: 'discuss',
            messages: [{ id: 'u1b', role: 'user', parts: [{ type: 'text', text: 'Explain Flexbox' }] }],
          }),
        }),
        { requestContext: midChunkCtx.context },
      )) as Response;
      await midChunkRes.text();
      await midChunkCtx.flushBackground();
      expect(db.balance).toBe(100);
      expect(db.reserved).toBe(0);

      // Case B: Client aborts BEFORE any main output -> CANCELLED with aborted_before_output
      const abortControllerB = new AbortController();
      fetchMock.mockImplementationOnce(async () => {
        abortControllerB.abort();
        return makeDeepSeekSse({ finishReason: 'stop', inputTokens: 100, outputTokens: 0 });
      });

      const abortCtxB = createContextWithWaitUntil();

      const abortResB = (await queryRoute(
        new Request('https://orix.dev/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
          signal: abortControllerB.signal,
          body: JSON.stringify({
            chatMode: 'discuss',
            messages: [{ id: 'u2', role: 'user', parts: [{ type: 'text', text: 'Explain React hooks' }] }],
          }),
        }),
        { requestContext: abortCtxB.context },
      )) as Response;
      await abortResB.text();
      await abortCtxB.flushBackground();
      expect(db.balance).toBe(100);
      expect(db.reserved).toBe(0);
    });
  });

  describe('1b. streamed output abort & disconnect accounting', () => {
    function makeControllableDeepSeekSse() {
      const encoder = new TextEncoder();

      let streamController!: ReadableStreamDefaultController<Uint8Array>;

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          streamController = controller;
        },
      });

      return {
        response: new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        }),
        pushChunk(payload: Record<string, unknown>) {
          streamController.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        },
        finish(usage = { prompt_tokens: 150, completion_tokens: 25, prompt_cache_hit_tokens: 0, total_tokens: 175 }) {
          streamController.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({
                id: 'chatcmpl-ctrl',
                object: 'chat.completion.chunk',
                model: 'deepseek-flash',
                choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
                usage,
              })}\n\n`,
            ),
          );
          streamController.enqueue(encoder.encode('data: [DONE]\n\n'));
          streamController.close();
        },
      };
    }

    async function readStreamUntil(
      response: Response,
      predicate: (accumulatedText: string) => boolean,
    ): Promise<string> {
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();

      let acc = '';

      while (true) {
        const { done, value } = await reader.read();

        if (value) {
          acc += decoder.decode(value, { stream: true });

          if (predicate(acc)) {
            void reader.cancel().catch(() => undefined);
            return acc;
          }
        }

        if (done) {
          return acc;
        }
      }
    }

    it('abort after one text-delta settles the fixed tier cost once (no refund)', async () => {
      const db = makeMockBillingState('free');
      setupMockSupabase(db);

      const sse = makeControllableDeepSeekSse();
      const abortController = new AbortController();

      fetchMock.mockImplementationOnce(async () => {
        setTimeout(() => {
          sse.pushChunk({
            id: 'chatcmpl-delta-1',
            object: 'chat.completion.chunk',
            model: 'deepseek-flash',
            choices: [
              { index: 0, delta: { role: 'assistant', content: 'Here is your full app code...' }, finish_reason: null },
            ],
          });
        }, 5);

        return sse.response;
      });

      const { context, flushBackground } = createContextWithWaitUntil();
      const { queryRoute } = createStaticHandler([{ path: '/api/chat', action: chatRoute.action }]);

      const res = (await queryRoute(
        new Request('https://orix.dev/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
          signal: abortController.signal,
          body: JSON.stringify({
            chatMode: 'discuss',
            messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Write an essay on TypeScript' }] }],
          }),
        }),
        { requestContext: context },
      )) as Response;

      await readStreamUntil(res, (txt) => txt.includes('Here is your full app code...'));
      abortController.abort();
      await flushBackground();

      expect(db.rpcCalls.filter((c) => c.fn === 'settle_credit_reservation')).toHaveLength(1);
      expect(db.rpcCalls.filter((c) => c.fn === 'cancel_credit_reservation')).toHaveLength(0);
      expect(db.reserved).toBe(0);
      expect(db.balance).toBeLessThan(100);
    });

    it('abort after only a tool-input-delta settles the fixed tier cost once', async () => {
      const db = makeMockBillingState('free');
      setupMockSupabase(db);

      const sse = makeControllableDeepSeekSse();
      const abortController = new AbortController();

      let resolveDeltaPushed!: () => void;

      const deltaPushed = new Promise<void>((resolve) => {
        resolveDeltaPushed = resolve;
      });

      fetchMock.mockImplementationOnce(async () => {
        setTimeout(() => {
          sse.pushChunk({
            id: 'chatcmpl-tool-1',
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
                      id: 'call_write_1',
                      type: 'function',
                      function: {
                        name: 'project_write_file',
                        arguments: '{"path":"src/App.tsx","content":"Build landing',
                      },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          });
          resolveDeltaPushed();
        }, 5);

        return sse.response;
      });

      const { context, flushBackground } = createContextWithWaitUntil({ ORIX_DEEPSEEK_THINKING: 'enabled' });
      const { queryRoute } = createStaticHandler([{ path: '/api/chat', action: chatRoute.action }]);

      const res = (await queryRoute(
        new Request('https://orix.dev/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
          signal: abortController.signal,
          body: JSON.stringify({
            chatMode: 'build',
            agentMode: true,
            files: {
              '/home/project/package.json': {
                type: 'file',
                content: '{"name":"app","scripts":{"dev":"vite","build":"vite build"}}',
              },
            },
            messages: [
              { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Build a landing page' }] },
              {
                id: 'a1',
                role: 'assistant',
                parts: [
                  {
                    type: 'tool-agent_plan',
                    toolCallId: 'call_plan_0',
                    state: 'output-available',
                    input: {
                      goal: 'Landing page',
                      steps: ['Write App'],
                      criteria: [{ id: 'ui', description: 'App renders' }],
                      requiresPreview: true,
                    },
                    output: {
                      plan: {
                        goal: 'Landing page',
                        steps: ['Write App'],
                        criteria: [{ id: 'ui', description: 'App renders' }],
                        requiresPreview: true,
                      },
                    },
                  },
                ],
              },
            ],
          }),
        }),
        { requestContext: context },
      )) as Response;

      await deltaPushed;

      // Allow stream reader to process the tool-input-delta chunk through the gateway before aborting
      await new Promise((resolve) => setTimeout(resolve, 40));
      abortController.abort();
      await res.body?.cancel().catch(() => undefined);
      await flushBackground();

      expect(db.rpcCalls.filter((c) => c.fn === 'settle_credit_reservation')).toHaveLength(1);
      expect(db.rpcCalls.filter((c) => c.fn === 'cancel_credit_reservation')).toHaveLength(0);
      expect(db.reserved).toBe(0);
      expect(db.balance).toBeLessThan(100);
    });

    it('abort before any chunk cancels with aborted_before_output and refunds in full', async () => {
      const db = makeMockBillingState('free');
      setupMockSupabase(db);

      const sse = makeControllableDeepSeekSse();
      const abortController = new AbortController();

      fetchMock.mockImplementationOnce(async () => {
        setTimeout(() => {
          abortController.abort();
        }, 5);

        return sse.response;
      });

      const { context, flushBackground } = createContextWithWaitUntil();
      const { queryRoute } = createStaticHandler([{ path: '/api/chat', action: chatRoute.action }]);

      const res = (await queryRoute(
        new Request('https://orix.dev/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
          signal: abortController.signal,
          body: JSON.stringify({
            chatMode: 'discuss',
            messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Hi' }] }],
          }),
        }),
        { requestContext: context },
      )) as Response;

      await res.text();
      await flushBackground();

      expect(db.rpcCalls.filter((c) => c.fn === 'cancel_credit_reservation')).toHaveLength(1);
      expect(db.rpcCalls.filter((c) => c.fn === 'settle_credit_reservation')).toHaveLength(0);
      expect(db.auditInserts.at(-1)?.refund_reason).toBe('aborted_before_output');
      expect(db.balance).toBe(100);
      expect(db.reserved).toBe(0);
    });

    it('abort during classifier or telemetry-only summary/selectContext cancels without counting telemetry tokens as output', async () => {
      // A: Abort during AutoPilot classifier -> rejected before reservation (0 reserve, 0 settle, 0 cancel)
      const dbClf = makeMockBillingState('free');
      setupMockSupabase(dbClf);

      const abortClf = new AbortController();

      fetchMock.mockImplementationOnce(async (_url, init) => {
        abortClf.abort();

        if (init?.signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }

        return makeJsonCompletion('TIER: 2');
      });

      const { context: ctxClf, flushBackground: flushClf } = createContextWithWaitUntil({
        ORIX_AUTOPILOT_CLASSIFIER: 'enabled',
        ZAI_API_KEY: 'sk-zai-test',
      });

      const { queryRoute } = createStaticHandler([{ path: '/api/chat', action: chatRoute.action }]);

      const resClf = (await queryRoute(
        new Request('https://orix.dev/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
          signal: abortClf.signal,
          body: JSON.stringify({
            chatMode: 'build',
            messages: [
              { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Create a custom interactive store' }] },
            ],
          }),
        }),
        { requestContext: ctxClf },
      ).catch((err: unknown) => {
        if (err instanceof Error && err.name === 'AbortError') {
          return null;
        }

        throw err;
      })) as Response | null;

      if (resClf) {
        await resClf.text().catch(() => undefined);
      }

      await flushClf();

      expect(dbClf.rpcCalls.filter((c) => c.fn === 'reserve_credits')).toHaveLength(0);
      expect(dbClf.rpcCalls.filter((c) => c.fn === 'settle_credit_reservation')).toHaveLength(0);
      expect(dbClf.balance).toBe(100);

      // B: Abort right after telemetry-only createSummary/selectContext BEFORE main stream emits any delta -> cancelled & refunded
      const dbSum = makeMockBillingState('free');
      setupMockSupabase(dbSum);

      const abortSum = new AbortController();
      const sse = makeControllableDeepSeekSse();

      fetchMock
        .mockResolvedValueOnce(
          makeJsonCompletion('Chat summary', { prompt_tokens: 140, completion_tokens: 75, total_tokens: 215 }),
        )
        .mockResolvedValueOnce(
          makeJsonCompletion(
            '<updateContextBuffer><includeFile path="/home/project/index.html"/></updateContextBuffer>',
            {
              prompt_tokens: 160,
              completion_tokens: 55,
              total_tokens: 215,
            },
          ),
        )
        .mockImplementationOnce(async () => {
          abortSum.abort();
          return sse.response;
        });

      const { context: ctxSum, flushBackground: flushSum } = createContextWithWaitUntil();

      const resSum = (await queryRoute(
        new Request('https://orix.dev/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
          signal: abortSum.signal,
          body: JSON.stringify({
            chatMode: 'build',
            agentMode: false,
            contextOptimization: true,
            files: { '/home/project/index.html': { type: 'file', content: '<h1>Hi</h1>' } },
            messages: [{ id: 'u2', role: 'user', parts: [{ type: 'text', text: 'Update heading' }] }],
          }),
        }),
        { requestContext: ctxSum },
      )) as Response;

      await resSum.text();
      await flushSum();

      expect(dbSum.rpcCalls.filter((c) => c.fn === 'cancel_credit_reservation')).toHaveLength(1);
      expect(dbSum.rpcCalls.filter((c) => c.fn === 'settle_credit_reservation')).toHaveLength(0);
      expect(dbSum.auditInserts.at(-1)?.refund_reason).toBe('aborted_before_output');
      expect(dbSum.balance).toBe(100);
      expect(dbSum.reserved).toBe(0);
    });

    it('abort followed by onEnd settles strictly once with fixed tier cost and never double-charges or cancels', async () => {
      const db = makeMockBillingState('pro');
      setupMockSupabase(db);

      const sse = makeControllableDeepSeekSse();
      const abortController = new AbortController();

      fetchMock.mockImplementationOnce(async () => {
        setTimeout(() => {
          sse.pushChunk({
            id: 'chatcmpl-race',
            object: 'chat.completion.chunk',
            model: 'deepseek-flash',
            choices: [
              { index: 0, delta: { role: 'assistant', content: 'Partial answer before stop' }, finish_reason: null },
            ],
          });
        }, 5);

        return sse.response;
      });

      const { context, flushBackground } = createContextWithWaitUntil();
      const { queryRoute } = createStaticHandler([{ path: '/api/chat', action: chatRoute.action }]);

      const res = (await queryRoute(
        new Request('https://orix.dev/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
          signal: abortController.signal,
          body: JSON.stringify({
            chatMode: 'discuss',
            requestedTier: 3,
            messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Architect a SaaS backend' }] }],
          }),
        }),
        { requestContext: context },
      )) as Response;

      await readStreamUntil(res, (txt) => txt.includes('Partial answer before stop'));
      abortController.abort();

      // Upstream still finishes cleanly right after client abort, causing stream onEnd to fire too.
      sse.finish({ prompt_tokens: 200, completion_tokens: 45, prompt_cache_hit_tokens: 0, total_tokens: 245 });
      await flushBackground();

      const settleCalls = db.rpcCalls.filter((c) => c.fn === 'settle_credit_reservation');
      expect(settleCalls).toHaveLength(1);
      expect(Number(settleCalls[0].args.p_actual_usage)).toBe(5);
      expect(db.rpcCalls.filter((c) => c.fn === 'cancel_credit_reservation')).toHaveLength(0);
      expect(db.balance).toBe(95);
      expect(db.reserved).toBe(0);
    });

    it('disconnect (signal aborted with no onEnd, including early abort before stream attaches) finalizes once and never sticks reserved credits', async () => {
      // A: Disconnect after output with no upstream close/onEnd -> settled strictly once
      const dbOut = makeMockBillingState('free');
      setupMockSupabase(dbOut);

      const sseOut = makeControllableDeepSeekSse();
      const abortOut = new AbortController();

      fetchMock.mockImplementationOnce(async () => {
        setTimeout(() => {
          sseOut.pushChunk({
            id: 'chatcmpl-disc-1',
            object: 'chat.completion.chunk',
            model: 'deepseek-flash',
            choices: [
              { index: 0, delta: { role: 'assistant', content: 'Streamed output token' }, finish_reason: null },
            ],
          });
        }, 5);

        return sseOut.response;
      });

      const { context: ctxOut, flushBackground: flushOut } = createContextWithWaitUntil();
      const { queryRoute } = createStaticHandler([{ path: '/api/chat', action: chatRoute.action }]);

      const resOut = (await queryRoute(
        new Request('https://orix.dev/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
          signal: abortOut.signal,
          body: JSON.stringify({
            chatMode: 'discuss',
            messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Write utility' }] }],
          }),
        }),
        { requestContext: ctxOut },
      )) as Response;

      await readStreamUntil(resOut, (txt) => txt.includes('Streamed output token'));
      abortOut.abort();
      await flushOut();

      expect(dbOut.rpcCalls.filter((c) => c.fn === 'settle_credit_reservation')).toHaveLength(1);
      expect(dbOut.rpcCalls.filter((c) => c.fn === 'cancel_credit_reservation')).toHaveLength(0);
      expect(dbOut.reserved).toBe(0);

      // B: Disconnect right during create_chat_turn (already-aborted signal before stream listener setup) -> cancelled strictly once
      const dbEarly = makeMockBillingState('free');
      const abortEarly = new AbortController();
      setupMockSupabase(dbEarly, (fn) => {
        if (fn === 'create_chat_turn') {
          abortEarly.abort();
        }
      });

      const { context: ctxEarly, flushBackground: flushEarly } = createContextWithWaitUntil();

      const resEarly = (await queryRoute(
        new Request('https://orix.dev/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
          signal: abortEarly.signal,
          body: JSON.stringify({
            chatMode: 'discuss',
            messages: [{ id: 'u2', role: 'user', parts: [{ type: 'text', text: 'Early disconnect' }] }],
          }),
        }),
        { requestContext: ctxEarly },
      ).catch((err: unknown) => {
        if (err instanceof Error && err.name === 'AbortError') {
          return null;
        }

        throw err;
      })) as Response | null;

      // Simulate client closing the HTTP body if a response stream was returned
      await resEarly?.body?.cancel();
      await flushEarly();

      expect(dbEarly.rpcCalls.filter((c) => c.fn === 'cancel_credit_reservation')).toHaveLength(1);
      expect(dbEarly.rpcCalls.filter((c) => c.fn === 'settle_credit_reservation')).toHaveLength(0);
      expect(dbEarly.balance).toBe(100);
      expect(dbEarly.reserved).toBe(0);
    });
  });

  describe('2. /api/llmcall and /api/enhancer BYOK gating, settlement, and Pro rate limits', () => {
    it('BYOK mode creates ZERO credit reservations on both /api/llmcall and /api/enhancer', async () => {
      const db = makeMockBillingState('free');
      setupMockSupabase(db);
      fetchMock.mockResolvedValue(makeJsonCompletion('Enhanced output'));

      const { context, flushBackground } = createContextWithWaitUntil({ ORIX_AI_MODE: 'byok' });

      const { queryRoute } = createStaticHandler([
        { path: '/api/llmcall', action: llmCallRoute.action },
        { path: '/api/enhancer', action: enhancerRoute.action },
      ]);

      const llmRes = (await queryRoute(
        new Request('https://orix.dev/api/llmcall', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://orix.dev',
            Cookie: 'apiKeys=%7B%22Deepseek%22%3A%22sk-byok-key%22%7D',
          },
          body: JSON.stringify({
            message: 'Say hi',
            model: 'deepseek-chat',
            provider: { name: 'Deepseek' },
            streamOutput: true,
          }),
        }),
        { requestContext: context },
      )) as Response;
      await llmRes.text();

      const enhRes = (await queryRoute(
        new Request('https://orix.dev/api/enhancer', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://orix.dev',
            Cookie: 'apiKeys=%7B%22Deepseek%22%3A%22sk-byok-key%22%7D',
          },
          body: JSON.stringify({
            message: 'Improve this prompt',
            model: 'deepseek-chat',
            provider: { name: 'Deepseek' },
          }),
        }),
        { requestContext: context },
      )) as Response;
      await enhRes.text();
      await flushBackground();

      expect(db.rpcCalls.filter((c) => c.fn === 'reserve_credits')).toHaveLength(0);
    });

    it('managed /api/enhancer allows Pro users past Free 3 RPM without reserving credits and logs audit via waitUntil', async () => {
      const db = makeMockBillingState('pro');
      setupMockSupabase(db);

      const { queryRoute } = createStaticHandler([
        { path: '/api/llmcall', action: llmCallRoute.action },
        { path: '/api/enhancer', action: enhancerRoute.action },
      ]);

      // Managed /api/llmcall returns 404
      const llmCtx = createContextWithWaitUntil();

      const llmRes = (await queryRoute(
        new Request('https://orix.dev/api/llmcall', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
          body: JSON.stringify({ message: 'Prompt 0', model: 'orix-default', provider: { name: 'ORIX AI' } }),
        }),
        { requestContext: llmCtx.context },
      )) as Response;
      expect(llmRes.status).toBe(404);

      // 4 consecutive /api/enhancer calls as Pro -> none rate limited (free limit is 3 RPM), 0 credit reservations
      for (let i = 0; i < 4; i++) {
        fetchMock.mockResolvedValueOnce(makeDeepSeekSse({ text: `Enhanced ${i}`, outputTokens: 20 }));

        const { context, ctx, flushBackground } = createContextWithWaitUntil();

        const res = (await queryRoute(
          new Request('https://orix.dev/api/enhancer', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
            body: JSON.stringify({ message: `Enhance ${i}`, model: 'orix-default', provider: { name: 'ORIX AI' } }),
          }),
          { requestContext: context },
        )) as Response;
        expect(res.status).toBe(200);
        await res.text();
        await flushBackground();
        expect(ctx.waitUntil).toHaveBeenCalled();
      }

      expect(db.rpcCalls.filter((c) => c.fn === 'reserve_credits')).toHaveLength(0);
      expect(db.rpcCalls.filter((c) => c.fn === 'settle_credit_reservation')).toHaveLength(0);
      expect(db.auditInserts).toHaveLength(4);
      expect(db.auditInserts.every((row) => row.credits_charged === 0)).toBe(true);

      // Managed /api/enhancer failure returns 503 cleanly without reserving credits
      fetchMock.mockResolvedValue(
        new Response(JSON.stringify({ error: { message: 'Down' } }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      const errCtx = createContextWithWaitUntil();

      const errRes = (await queryRoute(
        new Request('https://orix.dev/api/enhancer', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
          body: JSON.stringify({ message: 'Fail enhance', model: 'orix-default', provider: { name: 'ORIX AI' } }),
        }),
        { requestContext: errCtx.context },
      )) as Response;
      expect(errRes.status).toBe(503);
      await errCtx.flushBackground();
      expect(db.rpcCalls.filter((c) => c.fn === 'reserve_credits')).toHaveLength(0);
    });
  });

  describe('2b. free daily-capped /api/enhancer and 404 managed /api/llmcall', () => {
    it('managed /api/enhancer success creates NO reservation or credit_transactions row and logs audit with credits_charged 0 and tokens', async () => {
      const db = makeMockBillingState('free');
      setupMockSupabase(db);
      fetchMock.mockResolvedValueOnce(
        makeDeepSeekSse({
          text: 'Enhanced prompt output',
          inputTokens: 210,
          outputTokens: 85,
          cacheHitTokens: 120,
          cacheMissTokens: 90,
        }),
      );

      const { queryRoute } = createStaticHandler([{ path: '/api/enhancer', action: enhancerRoute.action }]);
      const { context, flushBackground } = createContextWithWaitUntil({ ORIX_RATE_LIMIT_BACKEND: 'postgres' });

      const res = (await queryRoute(
        new Request('https://orix.dev/api/enhancer', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
          body: JSON.stringify({ message: 'build a coffee landing page' }),
        }),
        { requestContext: context },
      )) as Response;

      expect(res.status).toBe(200);
      await expect(res.text()).resolves.toBe('Enhanced prompt output');
      await flushBackground();

      expect(db.rpcCalls.filter((c) => c.fn === 'reserve_credits')).toHaveLength(0);
      expect(db.rpcCalls.filter((c) => c.fn === 'settle_credit_reservation')).toHaveLength(0);
      expect(db.creditTxInserts).toHaveLength(0);
      expect(db.balance).toBe(100);
      expect(db.reserved).toBe(0);

      expect(db.auditInserts).toHaveLength(1);
      expect(db.auditInserts[0]).toMatchObject({
        endpoint: '/api/enhancer',
        credits_charged: 0,
        prompt_tokens: 210,
        completion_tokens: 85,
        total_tokens: 295,
        status_code: 200,
      });
    });

    it('11th free-plan /api/enhancer call in a day returns 429 with plain message and Retry-After', async () => {
      const db = makeMockBillingState('free');
      setupMockSupabase(db);

      const { queryRoute } = createStaticHandler([{ path: '/api/enhancer', action: enhancerRoute.action }]);

      for (let i = 0; i < 10; i++) {
        fetchMock.mockResolvedValueOnce(makeDeepSeekSse({ text: `Enhanced ${i}`, outputTokens: 15 }));

        const { context, flushBackground } = createContextWithWaitUntil({
          ORIX_RATE_LIMIT_BACKEND: 'postgres',
          ORIX_FREE_RPM: '100',
          ORIX_FREE_RPH: '1000',
        });

        const okRes = (await queryRoute(
          new Request('https://orix.dev/api/enhancer', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
            body: JSON.stringify({ message: `Enhance ${i}` }),
          }),
          { requestContext: context },
        )) as Response;
        expect(okRes.status).toBe(200);
        await okRes.text();
        await flushBackground();
      }

      const { context: limitCtx } = createContextWithWaitUntil({
        ORIX_RATE_LIMIT_BACKEND: 'postgres',
        ORIX_FREE_RPM: '100',
        ORIX_FREE_RPH: '1000',
      });

      const limitedRes = (await queryRoute(
        new Request('https://orix.dev/api/enhancer', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
          body: JSON.stringify({ message: '11th enhance' }),
        }),
        { requestContext: limitCtx },
      )) as Response;

      expect(limitedRes.status).toBe(429);

      const retryAfter = limitedRes.headers.get('Retry-After');
      expect(retryAfter).toBeTruthy();
      expect(Number(retryAfter)).toBeGreaterThan(0);

      const body = (await limitedRes.json()) as { message?: string };
      expect(body.message).toMatch(/Daily prompt enhancement limit reached\. It resets in \d+ hours?\./);
      expect(fetchMock).toHaveBeenCalledTimes(10);
    });

    it('pro plan /api/enhancer allows 50/day and supports ORIX_ENHANCER_DAILY_PRO override', async () => {
      const db = makeMockBillingState('pro');
      setupMockSupabase(db);

      // Pre-seed 49 daily calls for pro user
      db.rateLimits.set(`enhancer:daily:${testUser.id}`, 49);
      fetchMock.mockResolvedValueOnce(makeDeepSeekSse({ text: 'Pro 50th', outputTokens: 12 }));

      const { queryRoute } = createStaticHandler([{ path: '/api/enhancer', action: enhancerRoute.action }]);

      const { context, flushBackground } = createContextWithWaitUntil({
        ORIX_RATE_LIMIT_BACKEND: 'postgres',
        ORIX_PRO_RPM: '100',
        ORIX_PRO_RPH: '1000',
      });

      const res50 = (await queryRoute(
        new Request('https://orix.dev/api/enhancer', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
          body: JSON.stringify({ message: '50th call' }),
        }),
        { requestContext: context },
      )) as Response;
      expect(res50.status).toBe(200);
      await res50.text();
      await flushBackground();

      // 51st call hits 429
      const { context: ctx51 } = createContextWithWaitUntil({
        ORIX_RATE_LIMIT_BACKEND: 'postgres',
        ORIX_PRO_RPM: '100',
        ORIX_PRO_RPH: '1000',
      });
      const res51 = (await queryRoute(
        new Request('https://orix.dev/api/enhancer', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
          body: JSON.stringify({ message: '51st call' }),
        }),
        { requestContext: ctx51 },
      )) as Response;
      expect(res51.status).toBe(429);
      expect(res51.headers.get('Retry-After')).toBeTruthy();

      // Env override ORIX_ENHANCER_DAILY_PRO=52 allows one more
      fetchMock.mockResolvedValueOnce(makeDeepSeekSse({ text: 'Pro override 52', outputTokens: 10 }));

      const { context: ctxOverride, flushBackground: flushOverride } = createContextWithWaitUntil({
        ORIX_RATE_LIMIT_BACKEND: 'postgres',
        ORIX_PRO_RPM: '100',
        ORIX_PRO_RPH: '1000',
        ORIX_ENHANCER_DAILY_PRO: '52',
      });
      const resOverride = (await queryRoute(
        new Request('https://orix.dev/api/enhancer', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
          body: JSON.stringify({ message: 'Override call' }),
        }),
        { requestContext: ctxOverride },
      )) as Response;
      expect(resOverride.status).toBe(200);
      await resOverride.text();
      await flushOverride();
    });

    it('zero balance on /api/enhancer returns 402 via read-only check without reserving or calling model', async () => {
      const db = makeMockBillingState('free');
      db.balance = 0;
      setupMockSupabase(db);

      const { queryRoute } = createStaticHandler([{ path: '/api/enhancer', action: enhancerRoute.action }]);
      const { context } = createContextWithWaitUntil({ ORIX_RATE_LIMIT_BACKEND: 'postgres' });

      const res = (await queryRoute(
        new Request('https://orix.dev/api/enhancer', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
          body: JSON.stringify({ message: 'Enhance with 0 credits' }),
        }),
        { requestContext: context },
      )) as Response;

      expect(res.status).toBe(402);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(db.rpcCalls.filter((c) => c.fn === 'reserve_credits')).toHaveLength(0);
      expect(db.rpcCalls.filter((c) => c.fn === 'sweep_expired_credit_reservations')).toHaveLength(0);
    });

    it('limiter DB failure on /api/enhancer fails closed with 503 temporarily unavailable and makes no model call', async () => {
      const db = makeMockBillingState('free');
      db.failRateLimit = true;
      setupMockSupabase(db);

      const { queryRoute } = createStaticHandler([{ path: '/api/enhancer', action: enhancerRoute.action }]);
      const { context } = createContextWithWaitUntil({ ORIX_RATE_LIMIT_BACKEND: 'postgres' });

      const res = (await queryRoute(
        new Request('https://orix.dev/api/enhancer', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
          body: JSON.stringify({ message: 'Enhance during DB outage' }),
        }),
        { requestContext: context },
      )) as Response;

      expect(res.status).toBe(503);
      expect(await res.text()).toContain('temporarily unavailable');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('managed /api/llmcall returns 404 without invoking any model', async () => {
      const db = makeMockBillingState('free');
      setupMockSupabase(db);

      const { queryRoute } = createStaticHandler([{ path: '/api/llmcall', action: llmCallRoute.action }]);
      const { context } = createContextWithWaitUntil();

      const res = (await queryRoute(
        new Request('https://orix.dev/api/llmcall', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
          body: JSON.stringify({ message: 'Hello', streamOutput: false }),
        }),
        { requestContext: context },
      )) as Response;

      expect(res.status).toBe(404);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('3. runInBackground and ctx.waitUntil', () => {
    it('passes promises to context.cloudflare.ctx.waitUntil when available and catches rejections without throwing', async () => {
      const waitUntil = vi.fn();
      const fakeCtx = { cloudflare: { ctx: { waitUntil } } };

      runInBackground(fakeCtx, Promise.reject(new Error('settlement rpc hiccup')), 'test.bg');
      expect(waitUntil).toHaveBeenCalledTimes(1);
      await expect(waitUntil.mock.calls[0][0]).resolves.toBeUndefined();

      // Also safe when ctx.waitUntil is absent
      expect(() => runInBackground({}, Promise.reject(new Error('no ctx error')), 'test.noctx')).not.toThrow();
    });
  });

  describe('4. conversationId validation and api_audit_logs persistence', () => {
    it('validates conversationId in chatRequestSchema and records it in api_audit_logs', async () => {
      const valid = chatRequestSchema.safeParse({
        conversationId: 'conv_abc-123',
        messages: [{ role: 'user', parts: [{ type: 'text', text: 'Hi' }] }],
      });
      expect(valid.success).toBe(true);

      const invalidChars = chatRequestSchema.safeParse({
        conversationId: 'bad id with spaces; DROP TABLE',
        messages: [{ role: 'user', parts: [{ type: 'text', text: 'Hi' }] }],
      });
      expect(invalidChars.success).toBe(false);

      const db = makeMockBillingState('free');
      setupMockSupabase(db);
      fetchMock.mockResolvedValueOnce(makeDeepSeekSse({ text: 'Done', outputTokens: 20 }));

      const { context, flushBackground } = createContextWithWaitUntil();
      const { queryRoute } = createStaticHandler([{ path: '/api/chat', action: chatRoute.action }]);

      const convUuid = '00000000-0000-4000-8000-000000000777';

      const res = (await queryRoute(
        new Request('https://orix.dev/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
          body: JSON.stringify({
            chatMode: 'discuss',
            conversationId: convUuid,
            messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'What is Vite?' }] }],
          }),
        }),
        { requestContext: context },
      )) as Response;

      await res.text();
      await flushBackground();

      expect(
        db.auditInserts.some((row) => row.conversation_id === convUuid && row.client_conversation_id === convUuid),
      ).toBe(true);

      /*
       * Realistic local IndexedDB numeric chatId (e.g. "42") cannot be stored in UUID FK conversation_id,
       * so it must be persisted in client_conversation_id with conversation_id=null.
       */
      fetchMock.mockResolvedValueOnce(makeDeepSeekSse({ text: 'Local chat', outputTokens: 15 }));

      const localCtx = createContextWithWaitUntil();

      const localRes = (await queryRoute(
        new Request('https://orix.dev/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
          body: JSON.stringify({
            chatMode: 'discuss',
            conversationId: '42',
            messages: [{ id: 'u2', role: 'user', parts: [{ type: 'text', text: 'What is React?' }] }],
          }),
        }),
        { requestContext: localCtx.context },
      )) as Response;

      await localRes.text();
      await localCtx.flushBackground();

      expect(db.auditInserts.some((row) => row.client_conversation_id === '42' && row.conversation_id === null)).toBe(
        true,
      );
    });
  });

  describe('6. DeepSeek-down pre-stream 503/504/429 message & cancellation', () => {
    it.each([
      { status: 503, label: '503 service unavailable', body: { error: { message: 'Service Unavailable' } } },
      { status: 504, label: '504 timeout', body: { error: { message: 'Gateway timeout' } } },
      { status: 429, label: '429 rate limit', body: { error: { message: 'Rate limit reached' } } },
    ])(
      'gateway $label calls cancel exactly once, runs cancel via ctx.waitUntil, and tells user they were not charged',
      async ({ status, body }) => {
        const db = makeMockBillingState('pro');
        setupMockSupabase(db);

        // Two attempts possible when sameProviderRetries=1 on non-agent discuss chat
        fetchMock.mockImplementation(
          async () =>
            new Response(JSON.stringify(body), {
              status,
              headers: { 'Content-Type': 'application/json' },
            }),
        );

        const { context, ctx, flushBackground } = createContextWithWaitUntil();
        const { queryRoute } = createStaticHandler([{ path: '/api/chat', action: chatRoute.action }]);

        const res = (await queryRoute(
          new Request('https://orix.dev/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
            body: JSON.stringify({
              chatMode: 'discuss',
              messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Explain TypeScript generics' }] }],
            }),
          }),
          { requestContext: context },
        )) as Response;

        const sse = await res.text();
        await flushBackground();

        expect(ctx.waitUntil).toHaveBeenCalled();
        expect(db.rpcCalls.filter((c) => c.fn === 'cancel_credit_reservation')).toHaveLength(1);
        expect(db.rpcCalls.filter((c) => c.fn === 'settle_credit_reservation')).toHaveLength(0);
        expect(db.balance).toBe(100);
        expect(db.reserved).toBe(0);
        expect(sse.toLowerCase()).toContain('not charged');
      },
    );
  });

  describe('7. Diagnostic request mode log and cache token audit ordering', () => {
    it('logs one diagnostic info line per /api/chat request with mode/toolChoice/turnId and no prompt content', async () => {
      const db = makeMockBillingState('pro');
      setupMockSupabase(db);

      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

      try {
        const { queryRoute } = createStaticHandler([{ path: '/api/chat', action: chatRoute.action }]);

        // 1. Discuss mode -> toolCount 0, toolChoice 'none', no prompt leak
        fetchMock.mockResolvedValueOnce(makeDeepSeekSse({ text: 'Discuss answer', outputTokens: 20 }));

        const ctx1 = createContextWithWaitUntil();
        const secretPrompt = 'SENSITIVE_USER_PROMPT_SHOULD_NEVER_LOG_12345';

        const res1 = (await queryRoute(
          new Request('https://orix.dev/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
            body: JSON.stringify({
              chatMode: 'discuss',
              agentMode: false,
              messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: secretPrompt }] }],
            }),
          }),
          { requestContext: ctx1.context },
        )) as Response;
        await res1.text();
        await ctx1.flushBackground();

        const modeLines1 = logSpy.mock.calls
          .map((call) => call.map(String).join(' '))
          .filter((line) => line.includes('Chat request mode'));

        expect(modeLines1).toHaveLength(1);
        expect(modeLines1[0]).not.toContain(secretPrompt);

        const payload1 = JSON.parse(modeLines1[0].slice(modeLines1[0].indexOf('{')));
        expect(payload1).toMatchObject({
          chatMode: 'discuss',
          agentMode: false,
          agentLoopEnabled: false,
          toolCount: 0,
          toolChoice: 'none',
          thinkingEnabled: false,
          isContinuation: false,
        });
        expect(typeof payload1.turnId).toBe('string');

        // 2. Agent mode new turn -> named (agent_plan forced on step 0), then step 1 client tool keeps turn active
        logSpy.mockClear();
        fetchMock
          .mockResolvedValueOnce(
            makeDeepSeekSse({
              toolCall: {
                id: 'call_plan_1',
                name: 'agent_plan',
                arguments: JSON.stringify({
                  goal: 'Build app',
                  steps: ['Write index.html'],
                  criteria: [{ id: 'ui', description: 'Page renders' }],
                  requiresPreview: false,
                }),
              },
              outputTokens: 30,
            }),
          )
          .mockResolvedValueOnce(
            makeDeepSeekSse({
              toolCall: {
                id: 'call_write_1',
                name: 'project_write_file',
                arguments: JSON.stringify({ path: 'index.html', content: '<h1>Hello</h1>' }),
              },
              outputTokens: 25,
            }),
          );

        const ctx2 = createContextWithWaitUntil();

        const res2 = (await queryRoute(
          new Request('https://orix.dev/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
            body: JSON.stringify({
              chatMode: 'build',
              agentMode: true,
              messages: [{ id: 'u2', role: 'user', parts: [{ type: 'text', text: 'Build a simple page' }] }],
            }),
          }),
          { requestContext: ctx2.context },
        )) as Response;
        await res2.text();
        await ctx2.flushBackground();

        const modeLines2 = logSpy.mock.calls
          .map((call) => call.map(String).join(' '))
          .filter((line) => line.includes('Chat request mode'));
        expect(modeLines2).toHaveLength(1);

        const payload2 = JSON.parse(modeLines2[0].slice(modeLines2[0].indexOf('{')));
        expect(payload2).toMatchObject({
          chatMode: 'build',
          agentMode: true,
          agentLoopEnabled: true,
          toolChoice: 'named',
          thinkingEnabled: false,
          isContinuation: false,
        });
        expect(payload2.toolCount).toBeGreaterThan(0);

        const turnId2 = payload2.turnId as string;
        logSpy.mockClear();
        fetchMock.mockResolvedValueOnce(makeDeepSeekSse({ text: 'Thinking answer', outputTokens: 20 }));

        const ctx3 = createContextWithWaitUntil({ ORIX_DEEPSEEK_THINKING: 'enabled' });

        const res3 = (await queryRoute(
          new Request('https://orix.dev/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
            body: JSON.stringify({
              turnId: turnId2,
              chatMode: 'build',
              agentMode: true,
              messages: [
                { id: 'u2', role: 'user', parts: [{ type: 'text', text: 'Build a simple page' }] },
                {
                  id: 'a2',
                  role: 'assistant',
                  parts: [
                    {
                      type: 'tool-agent_plan',
                      toolCallId: 'call_plan_1',
                      state: 'output-available',
                      input: {
                        goal: 'Build app',
                        steps: ['Write index.html'],
                        criteria: [{ id: 'ui', description: 'Page renders' }],
                        requiresPreview: false,
                      },
                      output: {
                        plan: {
                          goal: 'Build app',
                          steps: ['Write index.html'],
                          criteria: [{ id: 'ui', description: 'Page renders' }],
                          requiresPreview: false,
                        },
                      },
                    },
                  ],
                },
              ],
            }),
          }),
          { requestContext: ctx3.context },
        )) as Response;
        await res3.text();
        await ctx3.flushBackground();

        const modeLines3 = logSpy.mock.calls
          .map((call) => call.map(String).join(' '))
          .filter((line) => line.includes('Chat request mode'));
        expect(modeLines3).toHaveLength(1);

        const payload3 = JSON.parse(modeLines3[0].slice(modeLines3[0].indexOf('{')));
        expect(payload3).toMatchObject({
          chatMode: 'build',
          agentMode: true,
          agentLoopEnabled: true,
          toolChoice: 'auto',
          thinkingEnabled: true,
          isContinuation: true,
          turnId: turnId2,
        });
      } finally {
        logSpy.mockRestore();
      }
    });

    it('records cache_hit_tokens and cache_miss_tokens before audit cost calculation without logging missing-cache warning or altering credits', async () => {
      resetMissingCacheFieldWarningForTests();

      const db = makeMockBillingState('pro');
      setupMockSupabase(db);

      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

      try {
        fetchMock.mockResolvedValueOnce(
          makeDeepSeekSse({
            text: 'Cached response output',
            finishReason: 'tool_calls',
            inputTokens: 6108,
            cacheHitTokens: 3456,
            cacheMissTokens: 2652,
            outputTokens: 250,
          }),
        );

        const { context, flushBackground } = createContextWithWaitUntil();
        const { queryRoute } = createStaticHandler([{ path: '/api/chat', action: chatRoute.action }]);

        const res = (await queryRoute(
          new Request('https://orix.dev/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
            body: JSON.stringify({
              chatMode: 'discuss',
              agentMode: false,
              messages: [
                {
                  id: 'u1',
                  role: 'user',
                  parts: [
                    {
                      type: 'text',
                      text: 'Create an interactive dashboard for comparing regional subscription plans with monthly billing breakdowns, currency conversion, exportable spreadsheets, and customer cohort analytics charts',
                    },
                  ],
                },
              ],
            }),
          }),
          { requestContext: context },
        )) as Response;

        await res.text();
        await flushBackground();

        const missingCacheWarnings = logSpy.mock.calls
          .map((call) => call.map(String).join(' '))
          .filter((line) => line.includes('Cache token fields missing from provider response'));

        expect(missingCacheWarnings).toEqual([]);

        // Credits charged remain unchanged (Tier 2 fixed = 2 credits)
        expect(db.rpcCalls.filter((c) => c.fn === 'settle_credit_reservation')).toHaveLength(1);
        expect(db.rpcCalls.find((c) => c.fn === 'settle_credit_reservation')?.args.p_actual_usage).toBe(2);
        expect(db.balance).toBe(98);

        expect(db.auditInserts).toHaveLength(1);

        const auditRow = db.auditInserts[0];
        expect(auditRow.cache_hit_tokens).toBe(3456);
        expect(auditRow.cache_miss_tokens).toBe(2652);
        expect(auditRow.credits_charged).toBe(2);

        const details = JSON.parse(String(auditRow.internal_error_details));
        expect(details.generationTokens).toMatchObject({
          inputTokens: 6108,
          outputTokens: 250,
          cacheHitTokens: 3456,
          cacheMissTokens: 2652,
        });

        const turnId = String(auditRow.turn_id);
        const turnRow = db.turns.get(turnId);
        expect(turnRow?.total_cache_hit_tokens).toBe(3456);
        expect(turnRow?.total_cache_miss_tokens).toBe(2652);

        // Turn continuation audit row also receives cache_hit_tokens / cache_miss_tokens without missing-cache warning
        fetchMock.mockResolvedValueOnce(
          makeDeepSeekSse({
            toolCall: {
              id: 'call_write_2',
              name: 'project_write_file',
              arguments: JSON.stringify({ path: 'index.html', content: '<h1>Pricing</h1>' }),
            },
            inputTokens: 7000,
            cacheHitTokens: 5800,
            cacheMissTokens: 1200,
            outputTokens: 100,
          }),
        );

        const contCtx = createContextWithWaitUntil();

        const contRes = (await queryRoute(
          new Request('https://orix.dev/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
            body: JSON.stringify({
              turnId,
              chatMode: 'build',
              agentMode: true,
              messages: [
                {
                  id: 'u1',
                  role: 'user',
                  parts: [
                    {
                      type: 'text',
                      text: 'Create an interactive dashboard for comparing regional subscription plans with monthly billing breakdowns, currency conversion, exportable spreadsheets, and customer cohort analytics charts',
                    },
                  ],
                },
                {
                  id: 'a1',
                  role: 'assistant',
                  parts: [
                    {
                      type: 'tool-agent_plan',
                      toolCallId: 'call_p1',
                      state: 'output-available',
                      input: {
                        goal: 'Pricing page',
                        steps: ['Create index.html'],
                        criteria: [{ id: 'ui', description: 'Renders' }],
                        requiresPreview: false,
                      },
                      output: {
                        plan: {
                          goal: 'Pricing page',
                          steps: ['Create index.html'],
                          criteria: [{ id: 'ui', description: 'Renders' }],
                          requiresPreview: false,
                        },
                      },
                    },
                  ],
                },
              ],
            }),
          }),
          { requestContext: contCtx.context },
        )) as Response;
        await contRes.text();
        await contCtx.flushBackground();

        expect(db.auditInserts).toHaveLength(2);
        expect(db.auditInserts[1].cache_hit_tokens).toBe(5800);
        expect(db.auditInserts[1].cache_miss_tokens).toBe(1200);
        expect(db.auditInserts[1].credits_charged).toBe(0);

        const contWarnings = logSpy.mock.calls
          .map((call) => call.map(String).join(' '))
          .filter((line) => line.includes('Cache token fields missing from provider response'));
        expect(contWarnings).toEqual([]);
      } finally {
        resetMissingCacheFieldWarningForTests();
        logSpy.mockRestore();
      }
    });
  });
});
