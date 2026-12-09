import type { User } from '@supabase/supabase-js';
import { generateText, isStepCount, type UIMessage } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { createStaticHandler, RouterContextProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetGatewayStateForTesting } from '~/lib/.server/ai-gateway';
import { createAgentLoopTools } from '~/lib/.server/llm/agent-loop';
import * as adminModule from '~/lib/.server/supabase/admin';
import { createSupabaseCookieAdapter } from '~/lib/.server/supabase/cookies';
import * as serverModule from '~/lib/.server/supabase/server';
import { getAgentLoopProgress, type AgentPlan } from '~/lib/common/agentLoop';
import type { AnyMessage } from '~/lib/persistence/messageMigration';
import * as chatRoute from '~/routes/api.chat';

const testUser: User = {
  id: 'usr_cache_test_1111',
  app_metadata: {},
  user_metadata: { full_name: 'Cache Tester' },
  aud: 'authenticated',
  created_at: '2026-12-01T00:00:00.000Z',
  email: 'cache@orix.studio',
  email_confirmed_at: '2026-12-01T00:01:00.000Z',
};

function createTestContext(extraEnv?: Record<string, string>) {
  return Object.assign(new RouterContextProvider(), {
    clientAddress: '127.0.0.1',
    cloudflare: {
      env: {
        SUPABASE_URL: 'https://orixproj.supabase.co',
        SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.anon-test-key',
        DEEPSEEK_API_KEY: 'sk-deepseek-cache-test-key',
        SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test_role_key',
        ORIX_ENFORCE_CREDITS: 'false',
        ORIX_AUTOPILOT_CLASSIFIER: 'disabled',
        ...extraEnv,
      },
    },
  });
}

function makeToolCallSseResponse(
  toolCalls: Array<{ id: string; name: string; arguments: object }>,
  usage = { prompt_tokens: 1200, completion_tokens: 40, prompt_cache_hit_tokens: 0, total_tokens: 1240 },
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

function setupMockSupabase() {
  const turns = new Map<string, Record<string, unknown>>();
  const turnId = '11111111-1111-4111-8111-111111111111';

  vi.spyOn(adminModule, 'createServiceRoleSupabaseClient').mockReturnValue({
    from: (table: string) => {
      if (table === 'credit_accounts') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { id: 'acc_cache_1', balance: 100, reserved_balance: 0 },
                error: null,
              }),
            }),
          }),
        };
      }

      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { plan_tier: 'pro' }, error: null }),
            }),
          }),
        };
      }

      return { insert: async () => ({ data: null, error: null }) };
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn === 'create_chat_turn') {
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
          created_at: '2026-12-09T12:00:00.000Z',
          expires_at: '2099-12-09T12:30:00.000Z',
        };
        turns.set(turnId, row);

        return { data: row, error: null };
      }

      if (fn === 'claim_chat_turn_continuation') {
        const row = turns.get(String(args.p_turn_id));

        if (!row) {
          return { data: null, error: null };
        }

        row.continuation_count = Number(row.continuation_count ?? 0) + 1;

        return { data: row, error: null };
      }

      if (fn === 'add_chat_turn_usage') {
        const row = turns.get(String(args.p_turn_id));

        if (!row) {
          return { data: null, error: null };
        }

        row.total_input_tokens = Number(row.total_input_tokens ?? 0) + Number(args.p_input_tokens ?? 0);
        row.total_output_tokens = Number(row.total_output_tokens ?? 0) + Number(args.p_output_tokens ?? 0);

        return { data: row, error: null };
      }

      return { data: null, error: null };
    },
  } as never);

  return { turnId };
}

interface DeepSeekPayload {
  tools?: Array<{ type: string; function?: { name: string } }>;
  tool_choice?: unknown;
  messages: Array<{ role: string; content: unknown; tool_calls?: unknown; tool_call_id?: string }>;
}

describe('Prompt-cache prefix stability across steps and HTTP continuations', () => {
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

  it('keeps tools and system byte-identical across Step 1, Step 2, Step 3, and HTTP continuation (with dynamic tail)', async () => {
    const { turnId } = setupMockSupabase();

    const plan: AgentPlan = {
      goal: 'Build a landing page',
      steps: ['Plan', 'Write index.html', 'Verify'],
      criteria: [{ id: 'landing', description: 'Landing page created and ready' }],
      requiresPreview: true,
    };

    const capturedPayloads: DeepSeekPayload[] = [];

    const responses = [
      // Request 1, Step 1: forced agent_plan (server-executed)
      makeToolCallSseResponse([{ id: 'call_plan_1', name: 'agent_plan', arguments: plan }]),

      // Request 1, Step 2: write package.json (client-executed, pauses stream)
      makeToolCallSseResponse([
        {
          id: 'call_write_1',
          name: 'project_write_file',
          arguments: {
            path: 'package.json',
            content: JSON.stringify({ name: 'demo', scripts: { build: 'vite build' } }),
          },
        },
      ]),

      // Request 2 (continuation, Step 3): model calls build tool cleanly
      makeToolCallSseResponse([
        {
          id: 'call_build_1',
          name: 'project_run_command',
          arguments: { command: 'npm run build', purpose: 'test' },
        },
      ]),

      // Request 3 (nudge continuation, Step 4): server injects Remaining requirements in trailing user message
      makeToolCallSseResponse([
        {
          id: 'call_dev_1',
          name: 'project_run_command',
          arguments: { command: 'npm run dev', purpose: 'run' },
        },
      ]),
    ];

    fetchMock.mockImplementation(async (_url, init) => {
      capturedPayloads.push(JSON.parse(String(init?.body ?? '{}')) as DeepSeekPayload);

      const next = responses.shift();

      if (!next) {
        throw new Error('Unexpected fetch call');
      }

      return next;
    });

    const { queryRoute } = createStaticHandler([{ path: '/api/chat', action: chatRoute.action }]);

    // Request 1: initial user prompt (runs Step 1 agent_plan -> Step 2 project_write_file)
    const initialUserMsg: UIMessage = {
      id: 'u1',
      role: 'user',
      parts: [{ type: 'text', text: 'Build a small landing page' }],
    };

    const res1 = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
        body: JSON.stringify({ chatMode: 'build', agentMode: true, messages: [initialUserMsg] }),
      }),
      { requestContext: createTestContext() },
    )) as Response;

    expect(res1.status).toBe(200);

    const sse1 = await res1.text();
    expect(capturedPayloads).toHaveLength(2);

    // Ensure dynamic loop tail did NOT leak into SSE client response
    expect(sse1).not.toContain('Use the supplied tools interface to make actual tool calls');

    const [step1, step2] = capturedPayloads;

    // 1. Constant, deterministically sorted tool list across Step 1 and Step 2
    const step1ToolNames = (step1.tools ?? []).map((t) => t.function?.name);
    expect(step1ToolNames).toContain('agent_plan');
    expect(step1ToolNames).toContain('agent_complete');
    expect(step1ToolNames).toContain('project_write_file');
    expect(step1ToolNames).toContain('project_run_command');
    expect(step1ToolNames).toEqual([...step1ToolNames].sort((a, b) => (a ?? '').localeCompare(b ?? '')));
    expect(JSON.stringify(step2.tools)).toBe(JSON.stringify(step1.tools));

    // Step 1 forces agent_plan via tool_choice while all tools stay in `tools`
    expect(step1.tool_choice).toEqual({ type: 'function', function: { name: 'agent_plan' } });
    expect(step2.tool_choice).toBe('required');

    // 2. Byte-identical system prompt across Step 1 and Step 2 (no dynamic loop guidance inside system)
    const sys1 = step1.messages.filter((m) => m.role === 'system');
    const sys2 = step2.messages.filter((m) => m.role === 'system');
    expect(sys1).toHaveLength(1);
    expect(JSON.stringify(sys2)).toBe(JSON.stringify(sys1));
    expect(String(sys1[0].content)).not.toContain('Call ONLY agent_plan in this step');

    // 3. Dynamic instructions sit ONLY in one trailing user message; prefix matches clean conversation
    expect(step1.messages.at(-1)?.role).toBe('user');
    expect(String(step1.messages.at(-1)?.content)).toContain('agent_plan');
    expect(step2.messages.at(-1)?.role).toBe('user');
    expect(String(step2.messages.at(-1)?.content)).toContain('project_write_file');

    // Step 2 did NOT duplicate Step 1's synthetic tail before Step 1's assistant response
    expect(step2.messages[0]).toEqual(step1.messages[0]); // system
    expect(step2.messages[1]).toEqual(step1.messages[1]); // user prompt u1
    expect(step2.messages[2].role).toBe('assistant'); // directly assistant tool-call (no synthetic Step 1 tail in between!)

    // Simulate client state after executing project_write_file, then Request 2 (continuation Step 3)
    const continuationMessages1: UIMessage[] = [
      initialUserMsg,
      {
        id: 'a1',
        role: 'assistant',
        parts: [
          { type: 'step-start' },
          {
            type: 'tool-agent_plan',
            toolCallId: 'call_plan_1',
            state: 'output-available',
            input: plan,
            output: { plan },
          },
          { type: 'step-start' },
          {
            type: 'tool-project_write_file',
            toolCallId: 'call_write_1',
            state: 'output-available',
            input: {
              path: 'package.json',
              content: JSON.stringify({ name: 'demo', scripts: { build: 'vite build' } }),
            },
            output: { path: 'package.json', written: true, changed: true },
          },
        ],
      },
    ];

    const projectFiles = {
      '/home/project/package.json': {
        type: 'file' as const,
        content: JSON.stringify({ name: 'demo', scripts: { build: 'vite build' } }),
      },
    };

    const res2 = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
        body: JSON.stringify({
          chatMode: 'build',
          agentMode: true,
          turnId,
          files: projectFiles,
          messages: continuationMessages1,
        }),
      }),
      { requestContext: createTestContext() },
    )) as Response;

    expect(res2.status).toBe(200);
    await res2.text();
    expect(capturedPayloads).toHaveLength(3);

    const step3 = capturedPayloads[2];

    // Step 3 (new HTTP continuation) keeps tools and system byte-identical to Step 1
    expect(JSON.stringify(step3.tools)).toBe(JSON.stringify(step1.tools));
    expect(JSON.stringify(step3.messages[0])).toBe(JSON.stringify(step1.messages[0]));

    // Prefix up through Step 2's messages matches byte-for-byte
    expect(JSON.stringify(step3.messages.slice(0, step2.messages.length - 1))).toBe(
      JSON.stringify(step2.messages.slice(0, -1)),
    );
    expect(step3.messages.at(-1)?.role).toBe('user');
    expect(String(step3.messages.at(-1)?.content)).toContain('Run the build script');

    // Request 3 (prose nudge continuation, Step 4): tools + system remain byte-identical, nudge is in trailing user message
    const nudgeMessages: UIMessage[] = [
      initialUserMsg,
      {
        id: 'a1',
        role: 'assistant',
        parts: [
          ...(continuationMessages1[1].parts ?? []),
          { type: 'step-start' },
          { type: 'text', text: 'I created package.json.' },
        ],
      },
    ];

    const res3 = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
        body: JSON.stringify({
          chatMode: 'build',
          agentMode: true,
          turnId,
          files: projectFiles,
          messages: nudgeMessages,
        }),
      }),
      { requestContext: createTestContext() },
    )) as Response;

    expect(res3.status).toBe(200);
    await res3.text();
    expect(capturedPayloads).toHaveLength(4);

    const step4 = capturedPayloads[3];
    expect(JSON.stringify(step4.tools)).toBe(JSON.stringify(step1.tools));
    expect(JSON.stringify(step4.messages[0])).toBe(JSON.stringify(step1.messages[0]));
    expect(String(step4.messages[0].content)).not.toContain('Remaining requirements:');
    expect(step4.messages.at(-1)?.role).toBe('user');
    expect(String(step4.messages.at(-1)?.content)).toContain('Remaining requirements:');
    expect(String(step4.messages.at(-1)?.content)).toContain('The preview never started.');
  });

  it('returns non-error { ok: false } when agent_plan is re-called without allowReplan, without resetting progress or triggering needsRepair', async () => {
    const plan: AgentPlan = {
      goal: 'Initial goal',
      steps: ['Plan', 'Edit', 'Run'],
      criteria: [{ id: 'c1', description: 'Built cleanly' }],
      requiresPreview: true,
    };

    const priorAssistantParts = [
      { type: 'tool-agent_plan', toolCallId: 'p1', state: 'output-available', input: plan, output: { plan } },
      {
        type: 'tool-project_write_file',
        toolCallId: 'w1',
        state: 'output-available',
        input: { path: 'src/App.tsx', content: 'export const App = () => <div />;' },
        output: { path: 'src/App.tsx', written: true, changed: true },
      },
      {
        type: 'tool-project_run_command',
        toolCallId: 'r1',
        state: 'output-available',
        input: { command: 'npm run dev', purpose: 'run' },
        output: { processId: 'dev', purpose: 'run', status: 'running', previewReady: true },
      },
    ];

    const priorMessages: AnyMessage[] = [
      { role: 'user', content: 'Build app' },
      {
        role: 'assistant',
        parts: priorAssistantParts,
      },
    ];

    const loop = createAgentLoopTools(priorMessages, true, true, ['project_write_file', 'project_run_command']);

    const secondPlanResult = await loop.tools.agent_plan.execute!(
      { ...plan, goal: 'Overwritten goal' },
      { toolCallId: 'p2', messages: [], context: {} },
    );

    expect(secondPlanResult).toEqual({
      ok: false,
      message: 'Plan already recorded; continue with project tools.',
    });
    expect((secondPlanResult as { isError?: boolean }).isError).toBeUndefined();

    // Progress must be completely unaffected if that result is appended to history
    const afterMessages: AnyMessage[] = [
      priorMessages[0],
      {
        role: 'assistant',
        parts: [
          ...priorAssistantParts,
          {
            type: 'tool-agent_plan',
            toolCallId: 'p2',
            state: 'output-available',
            input: { ...plan, goal: 'Overwritten goal' },
            output: secondPlanResult,
          },
        ],
      },
    ];

    const progress = getAgentLoopProgress(afterMessages, true);
    expect(progress.plan).toEqual(plan);
    expect(progress.edited).toBe(true);
    expect(progress.previewReady).toBe(true);
    expect(progress.needsRepair).toBe(false);
    expect(progress.needsCommandRepair).toBe(false);
  });

  it('keeps system message unchanged and puts trailing guidance cleanly across multi-step generateText without leaking into response.messages', async () => {
    const plan: AgentPlan = {
      goal: 'Ship UI',
      steps: ['Plan', 'Complete'],
      criteria: [{ id: 'ui', description: 'UI verified' }],
      requiresPreview: false,
    };

    const history: AnyMessage[] = [
      { role: 'user', content: 'Update index.html' },
      {
        role: 'assistant',
        parts: [
          { type: 'tool-agent_plan', toolCallId: 'p1', state: 'output-available', input: plan, output: { plan } },
          {
            type: 'tool-project_write_file',
            toolCallId: 'w1',
            state: 'output-available',
            input: { path: 'index.html', content: '<h1>Hi</h1>' },
            output: { path: 'index.html', written: true, changed: true },
          },
        ],
      },
    ];

    let callIndex = 0;

    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        const idx = callIndex++;

        if (idx === 0) {
          return {
            content: [
              {
                type: 'tool-call' as const,
                toolCallId: 'complete-1',
                toolName: 'agent_complete',
                input: JSON.stringify({ outcome: 'complete', summary: 'Done', criteria: [{ id: 'ui' }] }),
              },
            ],
            finishReason: { unified: 'tool-calls' as const, raw: 'tool_calls' },
            usage: {
              inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 5, reasoning: 0, text: 5 },
            },
            warnings: [],
          };
        }

        return {
          content: [{ type: 'text' as const, text: 'All done.' }],
          finishReason: { unified: 'stop' as const, raw: 'stop' },
          usage: {
            inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 5, reasoning: 0, text: 5 },
          },
          warnings: [],
        };
      },
    });

    const loop = createAgentLoopTools(history, true, false, ['project_write_file', 'project_run_command'], {
      projectInfo: { hasPackageJson: false, scripts: {}, hasTypeScript: false, hasRootIndexHtml: true },
    });

    const result = await generateText({
      model,
      system: 'STATIC SYSTEM PROMPT',
      prompt: 'Finish the static build.',
      tools: loop.tools,
      prepareStep: loop.prepareStep,
      stopWhen: isStepCount(4),
    });

    expect(model.doGenerateCalls).toHaveLength(2);
    expect(model.doGenerateCalls[0].prompt[0]).toEqual({ role: 'system', content: 'STATIC SYSTEM PROMPT' });
    expect(model.doGenerateCalls[1].prompt[0]).toEqual({ role: 'system', content: 'STATIC SYSTEM PROMPT' });

    // Every step keeps all tools present
    expect(model.doGenerateCalls[0].tools?.length).toBe(Object.keys(loop.tools).length);
    expect(model.doGenerateCalls[1].tools?.length).toBe(Object.keys(loop.tools).length);

    // Step 1's tail is NOT duplicated into Step 2's prompt history
    const call2Prompt = model.doGenerateCalls[1].prompt;

    const call2Texts = call2Prompt
      .filter((m) => m.role === 'user')
      .map((m) =>
        typeof m.content === 'string' ? m.content : m.content.map((p) => ('text' in p ? p.text : '')).join(''),
      );
    expect(call2Texts.filter((t) => t.includes('Call agent_complete alone'))).toHaveLength(0);
    expect(call2Texts.filter((t) => t.includes('completion gate accepted'))).toHaveLength(1);

    // Response messages do NOT contain synthetic tail messages
    expect(JSON.stringify(result.response.messages)).not.toContain('completion gate accepted');
  });

  it('uses auto tool_choice on Step 1 & Step 2 when DeepSeek thinking is enabled (ORIX_DEEPSEEK_THINKING / ORIX_TIER_3_DEEPSEEK_THINKING) and stays safe if agent_plan is skipped', async () => {
    setupMockSupabase();

    const capturedPayloads: DeepSeekPayload[] = [];

    const responses = [
      // Even if Step 1 model skips agent_plan and writes a file, server must not send named/required tool_choice.
      makeToolCallSseResponse([
        {
          id: 'call_write_skip_plan',
          name: 'project_write_file',
          arguments: { path: 'index.html', content: '<h1>Direct write</h1>' },
        },
      ]),
    ];

    fetchMock.mockImplementation(async (_url, init) => {
      capturedPayloads.push(JSON.parse(String(init?.body ?? '{}')) as DeepSeekPayload);

      const next = responses.shift();

      if (!next) {
        throw new Error('Unexpected fetch call');
      }

      return next;
    });

    const { queryRoute } = createStaticHandler([{ path: '/api/chat', action: chatRoute.action }]);
    const baseContext = createTestContext({ ORIX_TIER_3_DEEPSEEK_THINKING: 'enabled' });

    const res1 = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
        body: JSON.stringify({
          chatMode: 'build',
          agentMode: true,
          deepReasoning: true,
          messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Build a landing page.' }] }],
        }),
      }),
      { requestContext: baseContext },
    )) as Response;
    expect(res1.status).toBe(200);
    await res1.text();

    expect(capturedPayloads).toHaveLength(1);
    expect(capturedPayloads[0].tool_choice).toBe('auto');

    const tail1 = capturedPayloads[0].messages.at(-1);
    expect(tail1?.role).toBe('user');
    expect(JSON.stringify(tail1?.content)).toContain('Call agent_plan first');

    // Step 2 continuation after the model skipped agent_plan still instructs agent_plan and uses auto.
    capturedPayloads.length = 0;
    responses.push(
      makeToolCallSseResponse([
        {
          id: 'call_plan_after_skip',
          name: 'agent_plan',
          arguments: {
            goal: 'Build a landing page',
            steps: ['Plan', 'Complete'],
            criteria: [{ id: 'landing', description: 'Landing page created' }],
            requiresPreview: false,
          },
        },
      ]),
      makeToolCallSseResponse([
        {
          id: 'call_complete_after_plan',
          name: 'agent_complete',
          arguments: { outcome: 'complete', summary: 'Done', criteria: [{ id: 'landing' }] },
        },
      ]),

      // Final summary after agent_complete (requires 1 extra stop chunk)
      new Response(
        `data: ${JSON.stringify({
          id: 'chatcmpl-done',
          object: 'chat.completion.chunk',
          model: 'deepseek-flash',
          choices: [{ index: 0, delta: { role: 'assistant', content: 'Landing page built.' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1200, completion_tokens: 10, prompt_cache_hit_tokens: 1100, total_tokens: 1210 },
        })}\n\ndata: [DONE]\n\n`,
        { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } },
      ),
    );

    const envContext = createTestContext({ ORIX_DEEPSEEK_THINKING: 'enabled' });

    const res2 = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://orix.dev' },
        body: JSON.stringify({
          chatMode: 'build',
          agentMode: true,
          turnId: '11111111-1111-4111-8111-111111111111',
          files: {
            '/home/project/index.html': { type: 'file', content: '<h1>Direct write</h1>' },
          },
          messages: [
            { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Build a landing page.' }] },
            {
              id: 'a1',
              role: 'assistant',
              parts: [
                {
                  type: 'tool-project_write_file',
                  toolCallId: 'call_write_skip_plan',
                  state: 'output-available',
                  input: { path: 'index.html', content: '<h1>Direct write</h1>' },
                  output: { path: 'index.html', written: true, changed: true },
                },
              ],
            },
          ],
        }),
      }),
      { requestContext: envContext },
    )) as Response;
    expect(res2.status).toBe(200);
    await res2.text();

    expect(capturedPayloads.length).toBeGreaterThanOrEqual(2);
    expect(capturedPayloads[0].tool_choice).toBe('auto');
    expect(capturedPayloads[1].tool_choice).toBe('auto');
  });
});
