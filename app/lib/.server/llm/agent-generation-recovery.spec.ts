import type { User } from '@supabase/supabase-js';
import type { UIMessage } from 'ai';
import { createStaticHandler, RouterContextProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pruneFailedTrailingMessage } from '~/components/chat/toolActivity';
import {
  resetGatewayStateForTesting,
  subscribeGatewayUsage,
  type GatewayUsageMetadata,
} from '~/lib/.server/ai-gateway';
import { createAgentLoopTools } from '~/lib/.server/llm/agent-loop';
import * as adminModule from '~/lib/.server/supabase/admin';
import { createSupabaseCookieAdapter } from '~/lib/.server/supabase/cookies';
import * as serverModule from '~/lib/.server/supabase/server';
import { getAgentLoopProgress, type AgentPlan } from '~/lib/common/agentLoop';
import * as chatRoute from '~/routes/api.chat';

const DEEPSEEK_TEST_KEY = 'sk-deepseek-regression-test-key';

const testUser: User = {
  id: 'usr_agent_reg_1111',
  app_metadata: {},
  user_metadata: { full_name: 'Agent Tester' },
  aud: 'authenticated',
  created_at: '2026-12-01T00:00:00.000Z',
  email: 'agent-reg@orix.studio',
  email_confirmed_at: '2026-12-01T00:01:00.000Z',
};

function createTestContext(overrides: Record<string, string | undefined> = {}) {
  return Object.assign(new RouterContextProvider(), {
    clientAddress: '127.0.0.1',
    cloudflare: {
      env: {
        SUPABASE_URL: 'https://orixproj.supabase.co',
        SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.anon-test-key',
        DEEPSEEK_API_KEY: DEEPSEEK_TEST_KEY,
        SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test_role_key',
        ORIX_ENFORCE_CREDITS: 'true',
        ORIX_AUTOPILOT_CLASSIFIER: 'disabled',
        ...overrides,
      },
    },
  });
}

function makeToolCallSseResponse(
  toolCalls: Array<{ id: string; name: string; arguments: object }>,
  usage = { prompt_tokens: 80, completion_tokens: 30, total_tokens: 110 },
) {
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
                  tool_calls: toolCalls.map((call, index) => ({
                    index,
                    id: call.id,
                    type: 'function',
                    function: { name: call.name, arguments: JSON.stringify(call.arguments) },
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

function makeTextSseResponse(text: string, usage = { prompt_tokens: 60, completion_tokens: 20, total_tokens: 80 }) {
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({
            id: 'chatcmpl-text',
            object: 'chat.completion.chunk',
            model: 'deepseek-flash',
            choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }],
          })}\n\n`,
        ),
      );
      controller.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({
            id: 'chatcmpl-text',
            object: 'chat.completion.chunk',
            model: 'deepseek-flash',
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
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

function makeSseErrorResponse(message: string, status = 200) {
  if (status >= 400) {
    return Response.json({ error: { message, type: 'internal_server_error' } }, { status });
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encoder.encode(`data: ${JSON.stringify({ error: { message, type: 'internal_server_error' } })}\n\n`),
      );
      controller.close();
    },
  });

  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
}

function setupMockCreditRpc(rpcCalls: Array<{ fn: string; args: Record<string, unknown> }>) {
  vi.spyOn(adminModule, 'createServiceRoleSupabaseClient').mockReturnValue({
    from: (table: string) => {
      if (table === 'credit_accounts') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { id: 'acc_reg_1', balance: 100, reserved_balance: 0 }, error: null }),
            }),
          }),
        };
      }

      return { insert: async () => ({ data: null, error: null }) };
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args });

      if (fn === 'reserve_credits') {
        return {
          data: {
            reservation_id: `res_${rpcCalls.length}`,
            account_id: 'acc_reg_1',
            user_id: testUser.id,
            amount_reserved: args.p_amount,
            available_balance: 97.5,
            reserved_balance: args.p_amount,
            expires_at: '2026-12-30T00:00:00.000Z',
          },
          error: null,
        };
      }

      return {
        data: {
          status: 'success',
          reservation_id: args.p_reservation_id,
          amount_reserved: 2.5,
          amount_settled: args.p_actual_usage ?? 0,
          amount_refunded: 2.0,
          available_balance: 99.5,
          reserved_balance: 0,
        },
        error: null,
      };
    },
  } as never);
}

describe('ORIX Agent Multi-File Generation & Recovery Regression Suite', () => {
  const fetchMock = vi.fn<typeof fetch>();

  let unsubscribeUsage: (() => void) | undefined;
  let capturedUsage: GatewayUsageMetadata[] = [];

  beforeEach(() => {
    resetGatewayStateForTesting();
    capturedUsage = [];
    unsubscribeUsage = subscribeGatewayUsage((meta) => capturedUsage.push(meta));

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
    unsubscribeUsage?.();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('1 & 4. completes single-file generation (agent_plan -> project_write_file) with single-provider DeepSeek and credit settlement', async () => {
    const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    setupMockCreditRpc(rpcCalls);

    const plan: AgentPlan = {
      goal: 'Create single-file counter component',
      steps: ['Plan', 'Write Counter.tsx'],
      criteria: [{ id: 'counter', description: 'Counter file created' }],
      requiresPreview: true,
    };

    fetchMock
      .mockResolvedValueOnce(makeToolCallSseResponse([{ id: 'call_plan', name: 'agent_plan', arguments: plan }]))
      .mockResolvedValueOnce(
        makeToolCallSseResponse([
          {
            id: 'call_write_1',
            name: 'project_write_file',
            arguments: { path: 'src/Counter.tsx', content: 'export const Counter = () => <button>0</button>;\n' },
          },
        ]),
      );

    const { queryRoute } = createStaticHandler([{ path: '/api/chat', action: chatRoute.action }]);

    const res = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: 'sb-orixproj-auth-token=alice',
        },
        body: JSON.stringify({
          chatMode: 'build',
          agentMode: true,
          messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Create src/Counter.tsx' }] }],
        }),
      }),
      { requestContext: createTestContext() },
    )) as Response;

    expect(res.status).toBe(200);

    const sse = await res.text();
    expect(sse).toContain('"toolName":"agent_plan"');
    expect(sse).toContain('"toolName":"project_write_file"');
    expect(sse).toContain('src/Counter.tsx');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(capturedUsage.every((u) => u.provider === 'deepseek' && u.fallbackUsed === false)).toBe(true);
    expect(rpcCalls.map((c) => c.fn)).toContain('reserve_credits');
    expect(rpcCalls.map((c) => c.fn)).toContain('settle_credit_reservation');
  });

  it('2 & 9. executes multi-file portfolio generation while preserving inline reference-image context across turns', async () => {
    const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    setupMockCreditRpc(rpcCalls);

    const tinyPngDataUrl =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

    const plan: AgentPlan = {
      goal: 'Build multi-file portfolio matching reference image',
      steps: ['Plan', 'Inspect App.tsx', 'Write portfolio modules', 'Verify'],
      criteria: [{ id: 'portfolio', description: 'Portfolio UI created and verified' }],
      requiresPreview: true,
    };

    // Request 1: agent_plan -> project_read_file
    fetchMock
      .mockResolvedValueOnce(makeToolCallSseResponse([{ id: 'p1', name: 'agent_plan', arguments: plan }]))
      .mockResolvedValueOnce(
        makeToolCallSseResponse([
          { id: 'r1', name: 'project_read_file', arguments: { path: 'src/App.tsx', numbered: true } },
        ]),
      );

    const { queryRoute } = createStaticHandler([{ path: '/api/chat', action: chatRoute.action }]);

    const userMsgWithImage: UIMessage = {
      id: 'u-img',
      role: 'user',
      parts: [
        { type: 'text', text: 'Build a multi-file portfolio matching this design image' },
        { type: 'file', mediaType: 'image/png', url: tinyPngDataUrl },
      ],
    };

    const res1 = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev', Cookie: 'sb-orixproj-auth-token=a' },
        body: JSON.stringify({ chatMode: 'build', agentMode: true, messages: [userMsgWithImage] }),
      }),
      { requestContext: createTestContext() },
    )) as Response;
    expect(res1.status).toBe(200);

    const sse1 = await res1.text();
    expect(sse1).toContain('"toolName":"project_read_file"');

    // Confirm inline reference image reached @ai-sdk/deepseek payload as image_url
    const firstPayload = JSON.parse(String(fetchMock.mock.calls[0][1]?.body)) as {
      messages: Array<{ role: string; content: unknown }>;
    };

    const userMsgSent = firstPayload.messages.find((m) => m.role === 'user');
    expect(Array.isArray(userMsgSent?.content)).toBe(true);
    expect(JSON.stringify(userMsgSent?.content)).toContain('image_url');
    expect(JSON.stringify(userMsgSent?.content)).toContain(tinyPngDataUrl);

    // Request 2 (client returned project_read_file output -> multi-file writes -> later complete)
    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(
      makeToolCallSseResponse([
        {
          id: 'w1',
          name: 'project_write_file',
          arguments: { path: 'src/styles/portfolio.css', content: '.hero { color: #fff; }\n' },
        },
        {
          id: 'w2',
          name: 'project_write_file',
          arguments: {
            path: 'src/components/ProjectCard.tsx',
            content: 'export const ProjectCard = () => <article />;\n',
          },
        },
        {
          id: 'w3',
          name: 'project_write_file',
          arguments: {
            path: 'src/App.tsx',
            content: 'import "./styles/portfolio.css";\nexport function App() { return <main />; }\n',
          },
        },
      ]),
    );

    const res2 = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev', Cookie: 'sb-orixproj-auth-token=a' },
        body: JSON.stringify({
          chatMode: 'build',
          agentMode: true,
          messages: [
            userMsgWithImage,
            {
              id: 'a1',
              role: 'assistant',
              parts: [
                { type: 'step-start' },
                { type: 'tool-agent_plan', toolCallId: 'p1', state: 'output-available', input: plan, output: { plan } },
                { type: 'step-start' },
                {
                  type: 'tool-project_read_file',
                  toolCallId: 'r1',
                  state: 'output-available',
                  input: { path: 'src/App.tsx', numbered: true },
                  output: { path: 'src/App.tsx', revision: 'a'.repeat(64), content: '1| starter' },
                },
              ],
            },
          ],
        }),
      }),
      { requestContext: createTestContext() },
    )) as Response;

    expect(res2.status).toBe(200);

    const sse2 = await res2.text();
    expect(sse2).toContain('src/styles/portfolio.css');
    expect(sse2).toContain('src/components/ProjectCard.tsx');
    expect(sse2).toContain('src/App.tsx');
  });

  it('3. prevents AI_NoSuchToolError when DeepSeek requests project_read_file during planning (alone or alongside agent_plan)', async () => {
    const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    setupMockCreditRpc(rpcCalls);

    const plan: AgentPlan = {
      goal: 'Plan before reading project files',
      steps: ['Plan', 'Read', 'Edit'],
      criteria: [{ id: 'c1', description: 'Built cleanly' }],
      requiresPreview: true,
    };

    /*
     * Attempt 0: model emits project_read_file instead of forced toolChoice=agent_plan -> triggers recovery retry
     * Attempt 1: model emits BOTH agent_plan and project_read_file -> all tools stay present in constant tool list so both pass without AI_NoSuchToolError
     */
    fetchMock
      .mockResolvedValueOnce(
        makeToolCallSseResponse([{ id: 'bad_r0', name: 'project_read_file', arguments: { path: 'src/App.tsx' } }]),
      )
      .mockResolvedValueOnce(
        makeToolCallSseResponse([
          { id: 'good_plan', name: 'agent_plan', arguments: plan },
          { id: 'premature_read', name: 'project_read_file', arguments: { path: 'src/App.tsx', numbered: true } },
        ]),
      );

    const { queryRoute } = createStaticHandler([{ path: '/api/chat', action: chatRoute.action }]);

    const res = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev', Cookie: 'sb-orixproj-auth-token=a' },
        body: JSON.stringify({
          chatMode: 'build',
          agentMode: true,
          messages: [
            { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Read src/App.tsx and update portfolio' }] },
          ],
        }),
      }),
      { requestContext: createTestContext() },
    )) as Response;

    expect(res.status).toBe(200);

    const sse = await res.text();
    expect(sse).not.toContain('AI_NoSuchToolError');
    expect(sse).not.toContain('unavailable tool');
    expect(sse).toContain('"toolName":"agent_plan"');
    expect(sse).toContain('"toolName":"project_read_file"');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Check retry prompt explicitly instructed calling agent_plan
    const retryPayload = JSON.parse(String(fetchMock.mock.calls[1][1]?.body)) as {
      messages: Array<{ role: string; content: string }>;
    };
    expect(retryPayload.messages[0].content).toContain('Call agent_plan.');
  });

  it('5 & 6. retries DeepSeek internal error halfway through generation automatically in managed mode without double-charging credits', async () => {
    const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    setupMockCreditRpc(rpcCalls);

    const plan: AgentPlan = {
      goal: 'Recover from mid-build DeepSeek internal error',
      steps: ['Plan', 'Write Hero', 'Write Footer'],
      criteria: [{ id: 'hero', description: 'Hero and Footer written' }],
      requiresPreview: true,
    };

    /*
     * Step 0 succeeds (agent_plan); Step 1 hits transient DeepSeek internal error;
     * Step 1 recovery retry succeeds cleanly with project_write_file!
     */
    fetchMock
      .mockResolvedValueOnce(makeToolCallSseResponse([{ id: 'plan_1', name: 'agent_plan', arguments: plan }]))
      .mockResolvedValueOnce(makeSseErrorResponse('internal error; reference = gt87050dkr7674cmncdol3ah', 500))
      .mockResolvedValueOnce(
        makeToolCallSseResponse([
          {
            id: 'write_1',
            name: 'project_write_file',
            arguments: { path: 'src/Hero.tsx', content: 'export const Hero = () => <header />;\n' },
          },
        ]),
      );

    const { queryRoute } = createStaticHandler([{ path: '/api/chat', action: chatRoute.action }]);

    const res = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev', Cookie: 'sb-orixproj-auth-token=a' },
        body: JSON.stringify({
          chatMode: 'build',
          agentMode: true,
          messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Build multi-section app' }] }],
        }),
      }),
      { requestContext: createTestContext() },
    )) as Response;

    expect(res.status).toBe(200);

    const sse = await res.text();
    expect(sse).toContain('"toolName":"agent_plan"');
    expect(sse).toContain('"toolName":"project_write_file"');
    expect(sse).toContain('src/Hero.tsx');
    expect(sse).not.toContain('"type":"error"');
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // Only ONE credit reservation and ONE settlement for the entire retried request
    expect(rpcCalls.filter((c) => c.fn === 'reserve_credits')).toHaveLength(1);
    expect(rpcCalls.filter((c) => c.fn === 'settle_credit_reservation')).toHaveLength(1);
    expect(rpcCalls.filter((c) => c.fn === 'cancel_credit_reservation')).toHaveLength(0);
  });

  it('5b. never marks an incomplete build ready if DeepSeek internal error persists after retry', async () => {
    const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    setupMockCreditRpc(rpcCalls);

    const plan: AgentPlan = {
      goal: 'Fail safely if upstream persists failing',
      steps: ['Plan', 'Write files', 'Verify'],
      criteria: [{ id: 'app', description: 'Files created' }],
      requiresPreview: true,
    };

    fetchMock
      .mockResolvedValueOnce(makeToolCallSseResponse([{ id: 'plan_1', name: 'agent_plan', arguments: plan }]))
      .mockResolvedValueOnce(makeSseErrorResponse('internal error; reference = gt87050dkr7674cmncdol3ah', 200))
      .mockResolvedValueOnce(makeSseErrorResponse('internal error; reference = gt87050dkr7674cmncdol3ah', 500));

    const { queryRoute } = createStaticHandler([{ path: '/api/chat', action: chatRoute.action }]);

    const res = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev', Cookie: 'sb-orixproj-auth-token=a' },
        body: JSON.stringify({
          chatMode: 'build',
          agentMode: true,
          messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Build multi-file app' }] }],
        }),
      }),
      { requestContext: createTestContext() },
    )) as Response;

    const sse = await res.text();
    expect(sse).toContain('"type":"error"');
    expect(sse).not.toContain('"completed":true');
    expect(rpcCalls.filter((c) => c.fn === 'reserve_credits')).toHaveLength(1);
  });

  it('7 & 8. preserves partial files and active plan across continuation/resume without resetting to agent_plan-only or duplicating files', async () => {
    const plan: AgentPlan = {
      goal: 'Build multi-file portfolio',
      steps: ['Plan', 'Create Hero', 'Create Footer', 'Verify'],
      criteria: [{ id: 'portfolio', description: 'Portfolio works' }],
      requiresPreview: true,
    };

    const messagesWithPartialFiles: UIMessage[] = [
      { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Build a multi-file portfolio website' }] },
      {
        id: 'a1',
        role: 'assistant',
        parts: [
          { type: 'step-start' },
          { type: 'tool-agent_plan', toolCallId: 'p1', state: 'output-available', input: plan, output: { plan } },
          { type: 'step-start' },
          {
            type: 'tool-project_write_file',
            toolCallId: 'w1',
            state: 'output-available',
            input: { path: 'src/Hero.tsx', content: 'export const Hero = () => <section />;\n' },
            output: { path: 'src/Hero.tsx', written: true, created: true, changed: true },
          },
        ],
      },
    ];

    // 7. When an error occurs after partial writes, pruning does NOT delete the assistant message holding completed file writes
    expect(pruneFailedTrailingMessage(messagesWithPartialFiles)).toHaveLength(2);

    // An empty failed trailing assistant stub IS safely removed while user/completed messages stay intact
    const withEmptyStub: UIMessage[] = [...messagesWithPartialFiles, { id: 'a2-empty', role: 'assistant', parts: [] }];
    expect(pruneFailedTrailingMessage(withEmptyStub)).toHaveLength(2);
    expect(
      pruneFailedTrailingMessage([{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Build portfolio' }] }]),
    ).toHaveLength(1);

    // 8. User resumes with "continue" -> progress preserves active plan and edited=true instead of snapping back to activeTools=['agent_plan']
    const resumedMessages: UIMessage[] = [
      ...messagesWithPartialFiles,
      { id: 'u2', role: 'user', parts: [{ type: 'text', text: 'continue' }] },
    ];

    const progress = getAgentLoopProgress(resumedMessages as never, true);
    expect(progress.status).toBe('pending');
    expect(progress.plan).toEqual(plan);
    expect(progress.edited).toBe(true);

    const loop = createAgentLoopTools(resumedMessages as never, true, true, [
      'project_read_file',
      'project_write_file',
      'project_run_command',
    ]);

    const nextStep = loop.prepareStep({ steps: [] });
    expect(nextStep.toolChoice).toBe('required');
    expect((nextStep as { activeTools?: unknown }).activeTools).toBeUndefined();

    // End-to-end /api/chat continuation after interruption unlocks project_read_file/project_write_file directly
    const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    setupMockCreditRpc(rpcCalls);
    fetchMock.mockResolvedValueOnce(
      makeToolCallSseResponse([
        {
          id: 'w2',
          name: 'project_write_file',
          arguments: { path: 'src/Footer.tsx', content: 'export const Footer = () => <footer />;\n' },
        },
      ]),
    );

    const { queryRoute } = createStaticHandler([{ path: '/api/chat', action: chatRoute.action }]);

    const res = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev', Cookie: 'sb-orixproj-auth-token=a' },
        body: JSON.stringify({ chatMode: 'build', agentMode: true, messages: resumedMessages }),
      }),
      { requestContext: createTestContext() },
    )) as Response;

    expect(res.status).toBe(200);

    const sse = await res.text();
    expect(sse).not.toContain('AI_NoSuchToolError');
    expect(sse).toContain('src/Footer.tsx');
    expect(sse).not.toContain('src/Hero.tsx'); // Did not duplicate already-completed Hero.tsx
  });

  it('9. injects server-side nudge on unmet prose continuation and blocks nudging after 3 prose attempts', async () => {
    const plan: AgentPlan = {
      goal: 'Build app',
      steps: ['Plan', 'Write', 'Verify'],
      criteria: [{ id: 'app', description: 'App builds and previews' }],
      requiresPreview: true,
    };

    const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    setupMockCreditRpc(rpcCalls);

    const makeProseContinuationMessages = (proseCount: number): UIMessage[] => [
      { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Build a React app' }] },
      {
        id: 'a1',
        role: 'assistant',
        parts: [
          { type: 'step-start' },
          { type: 'tool-agent_plan', toolCallId: 'p1', state: 'output-available', input: plan, output: { plan } },
          {
            type: 'tool-project_write_file',
            toolCallId: 'w1',
            state: 'output-available',
            input: {
              path: 'package.json',
              content: JSON.stringify({ name: 'demo', scripts: { build: 'vite build' } }),
            },
            output: { path: 'package.json', written: true, changed: true },
          },
          ...Array.from({ length: proseCount }, (_, i) => [
            { type: 'step-start' as const },
            { type: 'text' as const, text: `Prose response #${i + 1}` },
          ]).flat(),
        ],
      },
    ];

    const { queryRoute } = createStaticHandler([{ path: '/api/chat', action: chatRoute.action }]);

    // 1st prose continuation: server injects nudge naming missing requirements
    fetchMock.mockResolvedValueOnce(
      makeToolCallSseResponse([
        { id: 'b1', name: 'project_run_command', arguments: { command: 'npm run build', purpose: 'test' } },
      ]),
    );

    const res1 = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev', Cookie: 'sb-orixproj-auth-token=a' },
        body: JSON.stringify({ chatMode: 'build', agentMode: true, messages: makeProseContinuationMessages(1) }),
      }),
      { requestContext: createTestContext() },
    )) as Response;

    expect(res1.status).toBe(200);
    await res1.text();

    const firstGatewayPayload = JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body ?? '{}')) as {
      messages?: Array<{ role?: string; content?: unknown }>;
    };

    const firstSystem = String(firstGatewayPayload.messages?.find((m) => m.role === 'system')?.content ?? '');
    expect(firstSystem).not.toContain('Remaining requirements:');

    const firstTail = String(firstGatewayPayload.messages?.at(-1)?.content ?? '');
    expect(firstGatewayPayload.messages?.at(-1)?.role).toBe('user');
    expect(firstTail).toContain('Remaining requirements:');
    expect(firstTail).toContain('The preview never started.');
    expect(firstTail).toContain('Run the build script');

    // 4th prose attempt (> 3 nudges): server forces tool_choice='none' and refuses to nudge further
    fetchMock.mockResolvedValueOnce(makeTextSseResponse('Stopping after max nudges.'));

    const res4 = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev', Cookie: 'sb-orixproj-auth-token=a' },
        body: JSON.stringify({ chatMode: 'build', agentMode: true, messages: makeProseContinuationMessages(4) }),
      }),
      { requestContext: createTestContext() },
    )) as Response;

    expect(res4.status).toBe(200);
    await res4.text();

    const fourthGatewayPayload = JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body ?? '{}')) as {
      tool_choice?: unknown;
      messages?: Array<{ role?: string; content?: unknown }>;
    };

    const fourthSystem = String(fourthGatewayPayload.messages?.find((m) => m.role === 'system')?.content ?? '');
    expect(fourthSystem).toBe(firstSystem);
    expect(String(fourthGatewayPayload.messages?.at(-1)?.content ?? '')).not.toContain('Remaining requirements:');
    expect(fourthGatewayPayload.tool_choice).toBe('none');
  });
});
