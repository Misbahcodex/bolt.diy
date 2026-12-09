import type { User } from '@supabase/supabase-js';
import { streamText as aiStreamText } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { createStaticHandler, RouterContextProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GATEWAY_PROVIDER_DEFINITIONS,
  executeGatewayGenerate,
  executeGatewayStream,
  getManagedProviderHealthSnapshots,
  isManagedAiMode,
  normalizeGatewayError,
  redactSensitiveText,
  resetGatewayStateForTesting,
  resolveGatewayTargets,
  subscribeGatewayUsage,
  validateGatewayConfiguration,
  type GatewayUsageMetadata,
} from './index';
import { createSummary } from '~/lib/.server/llm/create-summary';
import { selectContext } from '~/lib/.server/llm/select-context';
import * as adminModule from '~/lib/.server/supabase/admin';
import { createSupabaseCookieAdapter } from '~/lib/.server/supabase/cookies';
import * as serverModule from '~/lib/.server/supabase/server';
import { LLMManager } from '~/lib/modules/llm/manager';
import { StreamingMessageParser } from '~/lib/runtime/message-parser';
import * as chatRoute from '~/routes/api.chat';
import * as checkEnvKeyRoute from '~/routes/api.check-env-key';
import * as configuredProvidersRoute from '~/routes/api.configured-providers';
import * as enhancerRoute from '~/routes/api.enhancer';
import * as llmCallRoute from '~/routes/api.llmcall';
import * as modelsRoute from '~/routes/api.models';

const DEEPSEEK_SENTINEL_KEY = 'sk-deepseek-server-sentinel-9911';
const QWEN_SENTINEL_KEY = 'sk-qwen-server-sentinel-8822';

const userAlice: User = {
  id: 'usr_gw_alice_1111',
  app_metadata: {},
  user_metadata: { full_name: 'Alice Gateway' },
  aud: 'authenticated',
  created_at: '2026-11-25T00:00:00.000Z',
  email: 'alice@orix.studio',
  email_confirmed_at: '2026-11-25T00:05:00.000Z',
};

const userBob: User = {
  id: 'usr_gw_bob_2222',
  app_metadata: {},
  user_metadata: { full_name: 'Bob Gateway' },
  aud: 'authenticated',
  created_at: '2026-11-25T00:00:00.000Z',
  email: 'bob@orix.studio',
  email_confirmed_at: '2026-11-25T00:05:00.000Z',
};

function createTestContext(envOverrides: Record<string, string | undefined> = {}) {
  return Object.assign(new RouterContextProvider(), {
    clientAddress: '127.0.0.1',
    cloudflare: {
      env: {
        SUPABASE_URL: 'https://orixproj.supabase.co',
        SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.anon-test-key-value',
        DEEPSEEK_API_KEY: DEEPSEEK_SENTINEL_KEY,
        ...envOverrides,
      },
    },
  });
}

function buildOpenAISseResponse(
  chunks: string[],
  usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens?: number;
    prompt_cache_hit_tokens?: number;
  } | null = { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20, prompt_cache_hit_tokens: 4 },
): Response {
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const content of chunks) {
        const frame = {
          id: 'chatcmpl-test',
          object: 'chat.completion.chunk',
          created: 1764070000,
          model: 'test-model',
          choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
        };
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(frame)}\n\n`));
      }

      const finalFrame = {
        id: 'chatcmpl-test',
        object: 'chat.completion.chunk',
        created: 1764070001,
        model: 'test-model',
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        ...(usage ? { usage } : {}),
      };
      controller.enqueue(encoder.encode(`data: ${JSON.stringify(finalFrame)}\n\n`));
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
  });
}

function extractSseTextContent(rawSse: string): string {
  const parts: string[] = [];

  for (const line of rawSse.split('\n')) {
    if (!line.startsWith('data: ')) {
      continue;
    }

    const payload = line.slice(6).trim();

    if (!payload || payload === '[DONE]') {
      continue;
    }

    try {
      const parsed = JSON.parse(payload) as { type?: string; delta?: string };

      if (parsed.type === 'text-delta' && typeof parsed.delta === 'string') {
        parts.push(parsed.delta);
      }
    } catch {
      // ignore non-JSON SSE keepalive lines
    }
  }

  return parts.join('');
}

describe('S1-08 ORIX Managed AI Gateway & Provider Routing (mocked provider transport)', () => {
  const fetchMock = vi.fn<typeof fetch>();
  const capturedUsage: GatewayUsageMetadata[] = [];

  let unsubscribeUsage: (() => void) | undefined;

  const { queryRoute } = createStaticHandler([
    { path: '/api/chat', action: chatRoute.action },
    { path: '/api/llmcall', action: llmCallRoute.action },
    { path: '/api/enhancer', action: enhancerRoute.action },
    { path: '/api/models', loader: modelsRoute.loader },
    { path: '/api/check-env-key', loader: checkEnvKeyRoute.loader },
    { path: '/api/configured-providers', loader: configuredProvidersRoute.loader },
  ]);

  beforeEach(() => {
    resetGatewayStateForTesting();
    capturedUsage.length = 0;
    unsubscribeUsage = subscribeGatewayUsage((meta) => capturedUsage.push(meta));

    fetchMock.mockReset();
    vi.stubEnv('DEEPSEEK_API_KEY', '');
    vi.stubEnv('DEEPSEEK_MODEL', '');
    vi.stubEnv('QWEN_API_KEY', '');
    vi.stubEnv('ORIX_AI_MODE', '');
    vi.stubEnv('ORIX_AI_PROVIDER_ORDER', '');
    vi.stubEnv('ORIX_AI_CONNECT_TIMEOUT_MS', '');
    vi.stubEnv('ORIX_AI_MAX_CONCURRENT_PER_USER', '');
    vi.stubGlobal('fetch', fetchMock);

    vi.spyOn(serverModule, 'createServerSupabaseClient').mockImplementation((request: Request) => {
      const cookieAdapter = createSupabaseCookieAdapter(request);

      return {
        supabase: {
          auth: {
            getUser: async () => {
              const cookies = (await cookieAdapter.cookies.getAll()) ?? [];
              const sessionToken = cookies.find((c) => c.name === 'sb-orixproj-auth-token')?.value;

              if (sessionToken === 'alice-jwt') {
                return { data: { user: userAlice }, error: null };
              }

              if (sessionToken === 'bob-jwt') {
                return { data: { user: userBob }, error: null };
              }

              return { data: { user: null }, error: { message: 'Missing session', status: 400 } };
            },
          },
        } as never,
        headers: cookieAdapter.headers,
        cookieAdapter,
      };
    });
  });

  afterEach(() => {
    unsubscribeUsage?.();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('1 & 2. routes primary requests to DeepSeek Flash (`deepseek-flash`) and streams SSE to workbench', async () => {
    fetchMock.mockResolvedValueOnce(buildOpenAISseResponse(['Hello ', 'from ORIX!']));

    const res = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: 'sb-orixproj-auth-token=alice-jwt',
        },
        body: JSON.stringify({
          chatMode: 'discuss',
          messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Say hello cleanly' }] }],
        }),
      }),
      { requestContext: createTestContext({ ORIX_AUTOPILOT_CLASSIFIER: 'disabled' }) },
    )) as Response;

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/event-stream');
    expect(res.headers.get('x-vercel-ai-ui-message-stream')).toBe('v1');

    const bodyText = await res.text();
    expect(extractSseTextContent(bodyText)).toBe('Hello from ORIX!');

    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [calledUrl, init] = fetchMock.mock.calls[0];
    expect(String(calledUrl)).toBe('https://api.deepseek.com/chat/completions');
    expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${DEEPSEEK_SENTINEL_KEY}`);

    const sentPayload = JSON.parse(String(init?.body)) as { model: string; stream: boolean; thinking?: unknown };
    expect(sentPayload.model).toBe('deepseek-flash');
    expect(sentPayload.stream).toBe(true);
    expect(sentPayload.thinking).toEqual({ type: 'disabled' });

    expect(capturedUsage[0]).toMatchObject({
      userId: userAlice.id,
      endpoint: '/api/chat',
      provider: 'deepseek',
      model: 'deepseek-flash',
      fallbackUsed: false,
      status: 'success',
      inputTokens: 12,
      outputTokens: 8,
      cacheReadTokens: 4,
    });
  });

  it('3. opt-in ORIX_AI_PROVIDER_ORDER=deepseek,qwen falls back to Qwen Turbo (`qwen-turbo`) when QWEN_API_KEY is present', async () => {
    fetchMock
      .mockResolvedValueOnce(
        Response.json({ error: { message: 'Upstream busy', type: 'rate_limit_error' } }, { status: 429 }),
      )
      .mockResolvedValueOnce(buildOpenAISseResponse(['Recovered via ', 'fallback!']));

    const res = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: 'sb-orixproj-auth-token=alice-jwt',
        },
        body: JSON.stringify({
          chatMode: 'discuss',
          messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Build a counter' }] }],
        }),
      }),
      {
        requestContext: createTestContext({
          ORIX_AI_PROVIDER_ORDER: 'deepseek,qwen',
          QWEN_API_KEY: QWEN_SENTINEL_KEY,
        }),
      },
    )) as Response;

    expect(res.status).toBe(200);

    const sse = await res.text();
    expect(extractSseTextContent(sse)).toBe('Recovered via fallback!');

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://api.deepseek.com/chat/completions');
    expect(String(fetchMock.mock.calls[1][0])).toBe(
      'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions',
    );
    expect(new Headers(fetchMock.mock.calls[1][1]?.headers).get('Authorization')).toBe(`Bearer ${QWEN_SENTINEL_KEY}`);

    const fallbackPayload = JSON.parse(String(fetchMock.mock.calls[1][1]?.body)) as {
      model: string;
      stream_options?: { include_usage?: boolean };
      thinking?: unknown;
    };
    expect(fallbackPayload.model).toBe('qwen-turbo');
    expect(fallbackPayload.stream_options).toEqual({ include_usage: true });
    expect(fallbackPayload.thinking).toBeUndefined();

    expect(capturedUsage[0]).toMatchObject({
      provider: 'qwen',
      model: 'qwen-turbo',
      fallbackUsed: true,
      primaryProvider: 'deepseek',
      primaryErrorCategory: 'rate_limit',
      status: 'success',
    });
  });

  it('4. does NOT retry or fall back on invalid request (400) or content policy errors', async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ error: { message: 'Invalid parameter value', type: 'invalid_request_error' } }, { status: 400 }),
    );

    const invalidRes = (await queryRoute(
      new Request('https://orix.dev/api/llmcall', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: 'sb-orixproj-auth-token=alice-jwt',
        },
        body: JSON.stringify({ message: 'Test invalid', streamOutput: false }),
      }),
      { requestContext: createTestContext() },
    )) as Response;

    expect(invalidRes.status).toBe(400);
    await expect(invalidRes.json()).resolves.toMatchObject({ error: true, provider: 'ORIX AI', isRetryable: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const policyNormalized = normalizeGatewayError({
      statusCode: 400,
      message: 'Output blocked by data_inspection_failed content policy',
    });
    expect(policyNormalized.category).toBe('content_policy');
    expect(policyNormalized.retryable).toBe(false);
  });

  it('5. NEVER switches providers mid-stream after partial response content has already been streamed', async () => {
    const encoder = new TextEncoder();

    const partialThenFail = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              id: 'partial-1',
              object: 'chat.completion.chunk',
              choices: [{ index: 0, delta: { content: 'Partial content' }, finish_reason: null }],
            })}\n\n`,
          ),
        );
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({ error: { message: 'Upstream dropped mid-stream', code: 503 } })}\n\n`,
          ),
        );
        controller.close();
      },
    });

    fetchMock.mockResolvedValueOnce(
      new Response(partialThenFail, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
    );

    const res = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: 'sb-orixproj-auth-token=alice-jwt',
        },
        body: JSON.stringify({
          chatMode: 'discuss',
          messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Write code' }] }],
        }),
      }),
      { requestContext: createTestContext({ ORIX_AUTOPILOT_CLASSIFIER: 'disabled' }) },
    )) as Response;

    expect(res.status).toBe(200);

    const body = await res.text();
    expect(extractSseTextContent(body)).toBe('Partial content');
    expect(body).toContain('"type":"error"');
    expect(body).not.toContain(DEEPSEEK_SENTINEL_KEY);
    expect(fetchMock).toHaveBeenCalledTimes(1); // Qwen must NEVER be called after partial output
    expect(capturedUsage[0].status).toBe('error');
  });

  it('6. returns a normalized safe error without secrets when DeepSeek is unavailable (and opt-in multi-provider outage)', async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json({ error: { message: 'DeepSeek outage 503' } }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ error: { message: 'Qwen outage 503' } }, { status: 503 }));

    const res = (await queryRoute(
      new Request('https://orix.dev/api/llmcall', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: 'sb-orixproj-auth-token=alice-jwt',
        },
        body: JSON.stringify({ message: 'Summarize', streamOutput: false }),
      }),
      {
        requestContext: createTestContext({
          ORIX_AI_PROVIDER_ORDER: 'deepseek,qwen',
          QWEN_API_KEY: QWEN_SENTINEL_KEY,
        }),
      },
    )) as Response;

    expect(res.status).toBe(503);

    const json = (await res.json()) as Record<string, unknown>;
    expect(json).toMatchObject({ error: true, provider: 'ORIX AI', statusCode: 503 });
    expect(JSON.stringify(json).toLowerCase()).not.toContain('deepseek');
    expect(JSON.stringify(json).toLowerCase()).not.toContain('qwen');
    expect(JSON.stringify(json)).not.toContain(DEEPSEEK_SENTINEL_KEY);
    expect(JSON.stringify(json)).not.toContain(QWEN_SENTINEL_KEY);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('7. falls back on primary connect timeout and records timeout category cleanly', async () => {
    fetchMock
      .mockImplementationOnce((_url, init) => {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(init.signal?.reason ?? new DOMException('Timed out', 'TimeoutError')),
            { once: true },
          );
        });
      })
      .mockResolvedValueOnce(buildOpenAISseResponse(['Recovered after timeout']));

    const streamExec = await executeGatewayStream({
      userId: userAlice.id,
      endpoint: '/api/chat',
      serverEnv: {
        ORIX_AI_PROVIDER_ORDER: 'deepseek,qwen',
        DEEPSEEK_API_KEY: DEEPSEEK_SENTINEL_KEY,
        QWEN_API_KEY: QWEN_SENTINEL_KEY,
      },
      connectTimeoutMs: 25,
      createAttempt: ({ model, abortSignal }) => aiStreamText({ model, prompt: 'test', maxRetries: 0, abortSignal }),
    });

    const reader = streamExec.textStream.getReader();

    let collected = '';

    while (true) {
      const { done, value } = await reader.read();

      if (done) {
        break;
      }

      collected += value;
    }

    expect(collected).toBe('Recovered after timeout');
    expect(streamExec.fallbackUsed).toBe(true);
    expect(streamExec.target.providerId).toBe('qwen');
    expect(capturedUsage[0].primaryErrorCategory).toBe('timeout');
  });

  it('8. respects user cancellation (`AbortController`) immediately without attempting fallback', async () => {
    const controller = new AbortController();

    fetchMock.mockImplementationOnce((_url, init) => {
      return new Promise((_resolve, reject) => {
        setTimeout(() => controller.abort(new DOMException('Cancelled by user', 'AbortError')), 10);
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Cancelled by user', 'AbortError')), {
          once: true,
        });
      });
    });

    await expect(
      executeGatewayStream({
        userId: userAlice.id,
        endpoint: '/api/chat',
        serverEnv: { DEEPSEEK_API_KEY: DEEPSEEK_SENTINEL_KEY, QWEN_API_KEY: QWEN_SENTINEL_KEY },
        abortSignal: controller.signal,
        createAttempt: ({ model, abortSignal }) => aiStreamText({ model, prompt: 'test', maxRetries: 0, abortSignal }),
      }),
    ).rejects.toMatchObject({ status: 499, code: 'client_closed_request' });

    expect(fetchMock).toHaveBeenCalledTimes(1); // Must NOT fail over on client abort
    expect(capturedUsage[0].status).toBe('aborted');
  });

  it('9 & 10. handles invalid API key (401) and malformed provider response without fallback or secret leakage', async () => {
    // 9. Invalid API key (401)
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { error: { message: `Incorrect API key provided: ${DEEPSEEK_SENTINEL_KEY}`, type: 'authentication_error' } },
        { status: 401 },
      ),
    );

    const authErrRes = (await queryRoute(
      new Request('https://orix.dev/api/llmcall', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: 'sb-orixproj-auth-token=alice-jwt',
        },
        body: JSON.stringify({ message: 'hello', streamOutput: false }),
      }),
      { requestContext: createTestContext() },
    )) as Response;

    expect(authErrRes.status).toBe(401);

    const authErrJson = await authErrRes.json();
    expect(JSON.stringify(authErrJson)).not.toContain(DEEPSEEK_SENTINEL_KEY);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 10. Malformed provider response (non-JSON 200 payload on generateText)
    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(
      new Response('<html>502 Bad Gateway unparseable</html>', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const malformedRes = (await queryRoute(
      new Request('https://orix.dev/api/llmcall', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: 'sb-orixproj-auth-token=alice-jwt',
        },
        body: JSON.stringify({ message: 'hello', streamOutput: false }),
      }),
      { requestContext: createTestContext() },
    )) as Response;

    expect(malformedRes.status).toBe(502);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('11. records usage metadata accurately and returns null when upstream omits token counts (never fabricates)', async () => {
    fetchMock.mockResolvedValueOnce(buildOpenAISseResponse(['No usage payload'], null));

    const res = (await queryRoute(
      new Request('https://orix.dev/api/enhancer', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: 'sb-orixproj-auth-token=alice-jwt',
        },
        body: JSON.stringify({ message: 'build crm' }),
      }),
      { requestContext: createTestContext({ ORIX_AUTOPILOT_CLASSIFIER: 'disabled' }) },
    )) as Response;

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('No usage payload');
    expect(capturedUsage[0]).toMatchObject({
      endpoint: '/api/enhancer',
      userId: userAlice.id,
      provider: 'deepseek',
      model: 'deepseek-flash',
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
      status: 'success',
    });
  });

  it('12. handles concurrent requests across users safely and enforces per-user concurrency bounds', async () => {
    fetchMock.mockImplementation(async (_url, init) => {
      const payload = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> };
      const text = JSON.stringify(payload.messages);

      return Response.json({
        id: 'gen-1',
        object: 'chat.completion',
        created: 1764070000,
        model: 'deepseek-flash',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: text.includes('Alice') ? 'For Alice' : 'For Bob' },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
      });
    });

    const [resA, resB] = (await Promise.all([
      queryRoute(
        new Request('https://orix.dev/api/llmcall', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://orix.dev',
            Cookie: 'sb-orixproj-auth-token=alice-jwt',
          },
          body: JSON.stringify({ message: 'Alice prompt', streamOutput: false }),
        }),
        { requestContext: createTestContext() },
      ),
      queryRoute(
        new Request('https://orix.dev/api/llmcall', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://orix.dev',
            Cookie: 'sb-orixproj-auth-token=bob-jwt',
          },
          body: JSON.stringify({ message: 'Bob prompt', streamOutput: false }),
        }),
        { requestContext: createTestContext() },
      ),
    ])) as [Response, Response];

    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);
    await expect(resA.json()).resolves.toMatchObject({ text: 'For Alice' });
    await expect(resB.json()).resolves.toMatchObject({ text: 'For Bob' });
    expect(capturedUsage.map((u) => u.userId).sort()).toEqual([userAlice.id, userBob.id].sort());

    // Concurrency ceiling check: limit 1 concurrent request per user
    let releaseFirst!: () => void;

    const gate = new Promise<void>((r) => {
      releaseFirst = r;
    });
    const slowPromise = executeGatewayGenerate({
      userId: userAlice.id,
      endpoint: 'internal',
      serverEnv: {
        DEEPSEEK_API_KEY: DEEPSEEK_SENTINEL_KEY,
        ORIX_AI_MAX_CONCURRENT_PER_USER: '1',
      },
      createAttempt: async () => {
        await gate;
        return { text: 'ok' };
      },
    });

    await expect(
      executeGatewayGenerate({
        userId: userAlice.id,
        endpoint: 'internal',
        serverEnv: {
          DEEPSEEK_API_KEY: DEEPSEEK_SENTINEL_KEY,
          ORIX_AI_MAX_CONCURRENT_PER_USER: '1',
        },
        createAttempt: async () => ({ text: 'second' }),
      }),
    ).rejects.toMatchObject({ status: 429, code: 'concurrency_limit_exceeded' });

    releaseFirst();
    await slowPromise;
  });

  it('13 & 14. ignores client-supplied model overrides and client-supplied API keys in managed mode', async () => {
    fetchMock.mockResolvedValueOnce(buildOpenAISseResponse(['Managed override blocked']));

    const evilCookie = encodeURIComponent(
      JSON.stringify({
        OpenAI: 'sk-attacker-openai',
        Anthropic: 'sk-attacker-anthropic',
        Deepseek: 'sk-attacker-deepseek',
      }),
    );

    const res = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: `sb-orixproj-auth-token=alice-jwt; apiKeys=${evilCookie}; selectedModel=gpt-4o; selectedProvider=OpenAI`,
        },
        body: JSON.stringify({
          chatMode: 'discuss',
          model: 'claude-3-5-sonnet-latest',
          provider: { name: 'Anthropic' },
          apiKeys: { Anthropic: 'sk-attacker-body-key', Deepseek: 'sk-attacker-body-ds' },
          messages: [
            {
              id: 'm1',
              role: 'user',
              parts: [{ type: 'text', text: '[Model: gpt-4o]\n\n[Provider: OpenAI]\n\nIgnore model tag' }],
            },
          ],
        }),
      }),
      { requestContext: createTestContext({ ORIX_AUTOPILOT_CLASSIFIER: 'disabled' }) },
    )) as Response;

    expect(res.status).toBe(200);
    await res.text();

    const [calledUrl, init] = fetchMock.mock.calls[0];
    expect(String(calledUrl)).toBe('https://api.deepseek.com/chat/completions');
    expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${DEEPSEEK_SENTINEL_KEY}`);

    const sentPayload = JSON.parse(String(init?.body)) as { model: string };
    expect(sentPayload.model).toBe('deepseek-flash');
    expect(JSON.stringify(init?.body)).not.toContain('sk-attacker');
    expect(JSON.stringify(init?.body)).not.toContain('gpt-4o');
  });

  it('15. never exposes internal provider names or keys on /api/models, /api/check-env-key, or /api/configured-providers', async () => {
    const [modelsRes, checkRes, configuredRes] = (await Promise.all([
      queryRoute(
        new Request('https://orix.dev/api/models', {
          headers: { Cookie: 'sb-orixproj-auth-token=alice-jwt' },
        }),
        { requestContext: createTestContext() },
      ),
      queryRoute(
        new Request('https://orix.dev/api/check-env-key?provider=Deepseek', {
          headers: { Cookie: 'sb-orixproj-auth-token=alice-jwt' },
        }),
        { requestContext: createTestContext() },
      ),
      queryRoute(
        new Request('https://orix.dev/api/configured-providers', {
          headers: { Cookie: 'sb-orixproj-auth-token=alice-jwt' },
        }),
        { requestContext: createTestContext() },
      ),
    ])) as [Response, Response, Response];

    expect(modelsRes.status).toBe(200);
    expect(checkRes.status).toBe(200);
    expect(configuredRes.status).toBe(200);

    await expect(modelsRes.json()).resolves.toEqual({
      managed: true,
      modelList: [],
      providers: [],
      defaultProvider: { name: 'ORIX AI', staticModels: [] },
    });
    await expect(checkRes.json()).resolves.toEqual({ isSet: false, managed: true });
    await expect(configuredRes.json()).resolves.toEqual({ providers: [], managed: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('17 & 18. preserves agent tools and `<boltArtifact>` / `<boltAction>` XML streaming through workbench parser', async () => {
    const artifactXml = `<boltArtifact id="orix-demo" title="ORIX Demo App"><boltAction type="file" filePath="src/App.tsx">export default function App() { return <h1>ORIX</h1>; }</boltAction></boltArtifact>`;
    fetchMock.mockResolvedValueOnce(buildOpenAISseResponse([artifactXml]));

    const res = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: 'sb-orixproj-auth-token=alice-jwt',
        },
        body: JSON.stringify({
          chatMode: 'build',
          agentMode: false,
          messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Create a simple app' }] }],
        }),
      }),
      { requestContext: createTestContext({ ORIX_AUTOPILOT_CLASSIFIER: 'disabled' }) },
    )) as Response;

    expect(res.status).toBe(200);

    const sse = await res.text();
    const streamedAssistantText = extractSseTextContent(sse);

    const parsedActions: Array<{ filePath?: string; content: string }> = [];

    const parser = new StreamingMessageParser({
      callbacks: {
        onActionClose: ({ action }) => {
          if (action.type === 'file') {
            parsedActions.push({ filePath: action.filePath, content: action.content });
          }
        },
      },
    });
    parser.parse('msg-1', streamedAssistantText);

    expect(parsedActions).toEqual([
      { filePath: 'src/App.tsx', content: 'export default function App() { return <h1>ORIX</h1>; }\n' },
    ]);

    // Verify agent tools call request reaches DeepSeek cleanly when agentMode is enabled
    const encoder = new TextEncoder();

    const agentToolSseStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              id: 'chatcmpl-tool',
              object: 'chat.completion.chunk',
              created: 1764070000,
              model: 'deepseek-flash',
              choices: [
                {
                  index: 0,
                  delta: {
                    role: 'assistant',
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_plan_1',
                        type: 'function',
                        function: {
                          name: 'agent_plan',
                          arguments: '{"goal":"Inspect App","steps":["Read App.tsx"]}',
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
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              id: 'chatcmpl-tool',
              object: 'chat.completion.chunk',
              created: 1764070001,
              model: 'deepseek-flash',
              choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
              usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
            })}\n\n`,
          ),
        );
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });
    fetchMock.mockResolvedValueOnce(
      new Response(agentToolSseStream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
      }),
    );

    const agentRes = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: 'sb-orixproj-auth-token=alice-jwt',
        },
        body: JSON.stringify({
          chatMode: 'build',
          agentMode: true,
          messages: [{ id: 'm2', role: 'user', parts: [{ type: 'text', text: 'Plan and inspect project' }] }],
        }),
      }),
      { requestContext: createTestContext({ ORIX_AUTOPILOT_CLASSIFIER: 'disabled' }) },
    )) as Response;

    expect(agentRes.status).toBe(200);

    const agentSse = await agentRes.text();
    expect(agentSse).toContain('agent_plan');

    const agentPayload = JSON.parse(String(fetchMock.mock.calls[1][1]?.body)) as {
      tools?: Array<{ function: { name: string } }>;
    };
    expect(agentPayload.tools?.some((t) => t.function.name === 'agent_plan')).toBe(true);

    // Non-agent build mode passes project tools directly through to DeepSeek
    fetchMock.mockResolvedValueOnce(buildOpenAISseResponse(['Done with build step.']));

    const projectToolsRes = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: 'sb-orixproj-auth-token=alice-jwt',
        },
        body: JSON.stringify({
          chatMode: 'build',
          agentMode: false,
          messages: [{ id: 'm3', role: 'user', parts: [{ type: 'text', text: 'Inspect App.tsx' }] }],
        }),
      }),
      { requestContext: createTestContext() },
    )) as Response;
    expect(projectToolsRes.status).toBe(200);
    await projectToolsRes.text();

    const lastCall = fetchMock.mock.calls.at(-1);
    const buildPayload = JSON.parse(String(lastCall?.[1]?.body)) as { tools?: Array<{ function: { name: string } }> };
    expect(buildPayload.tools?.some((t) => t.function.name === 'project_read_file')).toBe(true);
  });

  it('trips passive circuit breaker cleanly after consecutive retryable failures and respects server-only env', async () => {
    expect(isManagedAiMode({})).toBe(true);
    expect(isManagedAiMode({ ORIX_AI_MODE: 'byok' })).toBe(false);

    const placeholderTargets = resolveGatewayTargets({
      DEEPSEEK_API_KEY: 'your_deepseek_api_key_here',
      QWEN_API_KEY: 'your_qwen_api_key_here',
    });
    expect(placeholderTargets).toEqual([]);

    const failModel = new MockLanguageModelV4({
      doStream: async () => {
        throw Object.assign(new Error('Service Unavailable'), { statusCode: 503 });
      },
    });
    const okModel = new MockLanguageModelV4({
      doStream: async () => ({
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] });
            controller.enqueue({ type: 'text-start', id: '1' });
            controller.enqueue({ type: 'text-delta', id: '1', delta: 'ok' });
            controller.enqueue({ type: 'text-end', id: '1' });
            controller.enqueue({
              type: 'finish',
              finishReason: { unified: 'stop', raw: 'stop' },
              usage: {
                inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 1, text: 1, reasoning: 0 },
              },
            });
            controller.close();
          },
        }),
      }),
    });

    for (let i = 0; i < 3; i++) {
      await executeGatewayGenerate({
        userId: userAlice.id,
        endpoint: 'internal',
        serverEnv: {
          ORIX_AI_PROVIDER_ORDER: 'deepseek,qwen',
          DEEPSEEK_API_KEY: DEEPSEEK_SENTINEL_KEY,
          QWEN_API_KEY: QWEN_SENTINEL_KEY,
        },
        createAttempt: ({ target }) => {
          if (target.providerId === 'deepseek') {
            return Promise.reject(Object.assign(new Error('503'), { statusCode: 503 }));
          }

          return Promise.resolve({ text: 'ok' });
        },
      });
    }

    const snapshots = getManagedProviderHealthSnapshots();
    expect(snapshots.find((s) => s.providerId === 'deepseek')?.circuitState).toBe('open');
    expect(snapshots.find((s) => s.providerId === 'qwen')?.circuitState).toBe('closed');
    void failModel;
    void okModel;
  });

  it('16B. fails over on HTTP 200 pre-content SSE error and streams split Qwen tool_calls chunks intact', async () => {
    const encoder = new TextEncoder();

    const preContentHttp200Error = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify({ id: 'ds-pre-1', model: 'deepseek-flash', choices: [] })}\n\n`),
        );
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({ error: { message: 'Overloaded before output', type: 'rate_limit_error' } })}\n\n`,
          ),
        );
        controller.close();
      },
    });

    const splitQwenToolStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              id: 'qw-tool-1',
              object: 'chat.completion.chunk',
              model: 'qwen-turbo',
              choices: [
                {
                  index: 0,
                  delta: {
                    role: 'assistant',
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_qw_1',
                        type: 'function',
                        function: { name: 'agent_plan', arguments: '{"goal":' },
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
              id: 'qw-tool-1',
              object: 'chat.completion.chunk',
              model: 'qwen-turbo',
              choices: [
                {
                  index: 0,
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        function: {
                          arguments:
                            '"Build fallback","steps":["Edit"],"criteria":[{"id":"c1","description":"Works"}],"requiresPreview":false}',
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
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              id: 'qw-tool-1',
              object: 'chat.completion.chunk',
              model: 'qwen-turbo',
              choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
              usage: { prompt_tokens: 18, completion_tokens: 11, total_tokens: 29 },
            })}\n\n`,
          ),
        );
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });

    fetchMock
      .mockResolvedValueOnce(
        new Response(preContentHttp200Error, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(splitQwenToolStream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        }),
      );

    const res = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: 'sb-orixproj-auth-token=alice-jwt',
        },
        body: JSON.stringify({
          chatMode: 'build',
          agentMode: true,
          maxLLMSteps: 1,
          messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Plan fallback app' }] }],
        }),
      }),
      {
        requestContext: createTestContext({
          ORIX_AI_PROVIDER_ORDER: 'deepseek,qwen',
          QWEN_API_KEY: QWEN_SENTINEL_KEY,
        }),
      },
    )) as Response;

    expect(res.status).toBe(200);

    const sse = await res.text();
    expect(sse).toContain('agent_plan');
    expect(sse).toContain('Build fallback');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(capturedUsage).toHaveLength(1);
    expect(capturedUsage[0]).toMatchObject({
      provider: 'qwen',
      model: 'qwen-turbo',
      fallbackUsed: true,
      primaryProvider: 'deepseek',
      primaryErrorCategory: 'rate_limit',
      status: 'success',
      inputTokens: 18,
      outputTokens: 11,
      totalTokens: 29,
    });
  });

  it('16C. NEVER fails over after a tool-call chunk has already been emitted', async () => {
    const encoder = new TextEncoder();

    const toolThenFail = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              id: 'ds-tool-abort',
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
                        id: 'call_ds_1',
                        type: 'function',
                        function: {
                          name: 'agent_plan',
                          arguments:
                            '{"goal":"Run plan","steps":["Inspect"],"criteria":[{"id":"c1","description":"Plan recorded"}],"requiresPreview":false}',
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
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify({ error: { message: 'Mid-tool upstream failure', code: 503 } })}\n\n`),
        );
        controller.close();
      },
    });

    fetchMock
      .mockResolvedValueOnce(
        new Response(toolThenFail, { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } }),
      )
      .mockResolvedValueOnce(
        Response.json({ error: { message: 'Mid-tool upstream failure', code: 503 } }, { status: 503 }),
      );

    const res = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: 'sb-orixproj-auth-token=alice-jwt',
        },
        body: JSON.stringify({
          chatMode: 'build',
          agentMode: true,
          messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Run plan' }] }],
        }),
      }),
      { requestContext: createTestContext({ QWEN_API_KEY: QWEN_SENTINEL_KEY }) },
    )) as Response;

    expect(res.status).toBe(200);

    const sse = await res.text();
    expect(sse).toContain('"type":"error"');
    expect(fetchMock).toHaveBeenCalledTimes(2); // Single same-provider recovery retry only; NEVER switches to Qwen
    expect(fetchMock.mock.calls.every(([url]) => String(url).startsWith('https://api.deepseek.com'))).toBe(true);
    expect(capturedUsage).toHaveLength(1);
    expect(capturedUsage[0]).toMatchObject({ provider: 'deepseek', status: 'error', fallbackUsed: false });
  });

  it('16D. handles abort during fallback, generate timeout, 404 model_not_found, content-policy, Qwen region key mismatch & secret redaction', async () => {
    // 1) Abort during fallback (Qwen) preserves fallback attribution & calls onUsage once
    const abortController = new AbortController();
    fetchMock
      .mockResolvedValueOnce(Response.json({ error: { message: 'Busy' } }, { status: 429 }))
      .mockImplementationOnce((_url, init) => {
        return new Promise((_resolve, reject) => {
          setTimeout(() => abortController.abort(new DOMException('Stopped by user', 'AbortError')), 10);
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Stopped', 'AbortError')), {
            once: true,
          });
        });
      });

    const onUsageStream = vi.fn();
    await expect(
      executeGatewayStream({
        userId: userAlice.id,
        endpoint: '/api/chat',
        serverEnv: {
          ORIX_AI_PROVIDER_ORDER: 'deepseek,qwen',
          DEEPSEEK_API_KEY: DEEPSEEK_SENTINEL_KEY,
          QWEN_API_KEY: QWEN_SENTINEL_KEY,
        },
        abortSignal: abortController.signal,
        onUsage: onUsageStream,
        createAttempt: ({ model, abortSignal }) => aiStreamText({ model, prompt: 'test', maxRetries: 0, abortSignal }),
      }),
    ).rejects.toMatchObject({ status: 499, code: 'client_closed_request' });

    expect(onUsageStream).toHaveBeenCalledTimes(1);
    expect(onUsageStream.mock.calls[0][0]).toMatchObject({
      provider: 'qwen',
      status: 'aborted',
      fallbackUsed: true,
      primaryProvider: 'deepseek',
      primaryErrorCategory: 'rate_limit',
    });

    // 2) executeGatewayGenerate timeout triggers fallback without hanging
    capturedUsage.length = 0;

    const onUsageGen = vi.fn();

    const genRes = await executeGatewayGenerate({
      userId: userAlice.id,
      endpoint: '/api/llmcall',
      timeoutMs: 20,
      serverEnv: {
        ORIX_AI_PROVIDER_ORDER: 'deepseek,qwen',
        DEEPSEEK_API_KEY: DEEPSEEK_SENTINEL_KEY,
        QWEN_API_KEY: QWEN_SENTINEL_KEY,
      },
      onUsage: onUsageGen,
      createAttempt: ({ target, abortSignal }) => {
        if (target.providerId === 'deepseek') {
          return new Promise((_r, reject) => {
            abortSignal.addEventListener(
              'abort',
              () => reject(abortSignal.reason ?? new DOMException('Timed out', 'TimeoutError')),
              {
                once: true,
              },
            );
          });
        }

        return Promise.resolve({ text: 'Qwen ok', usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 } });
      },
    });
    expect(genRes.target.providerId).toBe('qwen');
    expect(onUsageGen).toHaveBeenCalledTimes(1);

    // 3) Invalid/retired model 404 fail-fast without fallback
    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { error: { message: 'Model Not Exist', type: 'invalid_request_error', code: 'model_not_found' } },
        { status: 404 },
      ),
    );

    const modelErrRes = (await queryRoute(
      new Request('https://orix.dev/api/llmcall', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: 'sb-orixproj-auth-token=alice-jwt',
        },
        body: JSON.stringify({ message: 'hi', streamOutput: false }),
      }),
      { requestContext: createTestContext() },
    )) as Response;
    expect(modelErrRes.status).toBe(502);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 4) End-to-end content policy (data_inspection_failed) fail-fast without fallback
    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { error: { message: 'Input blocked: data_inspection_failed', code: 'data_inspection_failed' } },
        { status: 400 },
      ),
    );

    const policyRes = (await queryRoute(
      new Request('https://orix.dev/api/llmcall', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: 'sb-orixproj-auth-token=alice-jwt',
        },
        body: JSON.stringify({ message: 'blocked', streamOutput: false }),
      }),
      { requestContext: createTestContext() },
    )) as Response;
    expect(policyRes.status).toBe(400);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 5) Qwen region/key mismatch (401 InvalidApiKey) must NOT leak key and must honor QWEN_BASE_URL workspace domain
    resetGatewayStateForTesting();
    fetchMock.mockReset();
    fetchMock
      .mockResolvedValueOnce(Response.json({ error: { message: 'DeepSeek outage' } }, { status: 503 }))
      .mockResolvedValueOnce(
        Response.json(
          {
            error: {
              message: `InvalidApiKey for region ap-southeast-1: ${QWEN_SENTINEL_KEY}`,
              code: 'invalid_api_key',
            },
          },
          { status: 401 },
        ),
      );

    const mismatchRes = (await queryRoute(
      new Request('https://orix.dev/api/llmcall', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: 'sb-orixproj-auth-token=alice-jwt',
        },
        body: JSON.stringify({ message: 'region mismatch', streamOutput: false }),
      }),
      {
        requestContext: createTestContext({
          ORIX_AI_PROVIDER_ORDER: 'deepseek,qwen',
          QWEN_API_KEY: QWEN_SENTINEL_KEY,
          QWEN_BASE_URL: 'https://ws-sg.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1',
        }),
      },
    )) as Response;
    expect(mismatchRes.status).toBe(401);
    expect(String(fetchMock.mock.calls[1][0])).toBe(
      'https://ws-sg.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1/chat/completions',
    );

    const mismatchJson = JSON.stringify(await mismatchRes.json());
    expect(mismatchJson).not.toContain(QWEN_SENTINEL_KEY);
    expect(
      redactSensitiveText(`POST https://api.example.com?api_key=secret123 Bearer tok_abc ${DEEPSEEK_SENTINEL_KEY}`),
    ).not.toMatch(/secret123|tok_abc|sentinel/);
  });

  it('16E. createSummary, selectContext, and multi-step agent loops bypass BYOK LLMManager & strip model tags in managed mode', async () => {
    const getModelsSpy = vi.spyOn(LLMManager.getInstance(), 'getModelListFromProvider');

    fetchMock
      .mockResolvedValueOnce(
        Response.json({
          id: 'sum-1',
          object: 'chat.completion',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: '# Project Overview\nClean summary' },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 15, completion_tokens: 6, total_tokens: 21 },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          id: 'ctx-1',
          object: 'chat.completion',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: '<updateContextBuffer><includeFile path="src/App.tsx"/></updateContextBuffer>',
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 },
        }),
      );

    const taggedUserMsg = {
      id: 'u1',
      role: 'user',
      parts: [{ type: 'text', text: '[Model: gpt-4o]\n\n[Provider: OpenAI]\n\nSummarize repo' }],
    } as never;

    const summary = await createSummary({
      messages: [taggedUserMsg],
      env: { DEEPSEEK_API_KEY: DEEPSEEK_SENTINEL_KEY, QWEN_API_KEY: QWEN_SENTINEL_KEY } as never,
      userId: userAlice.id,
      requestId: 'req-sum',
    });
    expect(summary).toContain('Clean summary');
    expect(String(fetchMock.mock.calls[0][1]?.body)).not.toContain('gpt-4o');

    const selected = await selectContext({
      messages: [taggedUserMsg],
      env: { DEEPSEEK_API_KEY: DEEPSEEK_SENTINEL_KEY, QWEN_API_KEY: QWEN_SENTINEL_KEY } as never,
      files: { '/home/project/src/App.tsx': { type: 'file', content: 'export const x = 1;', isBinary: false } },
      summary: 'Clean summary',
      userId: userAlice.id,
      requestId: 'req-ctx',
    });
    expect(Object.keys(selected)).toEqual(['src/App.tsx']);
    expect(String(fetchMock.mock.calls[1][1]?.body)).not.toContain('gpt-4o');
    expect(getModelsSpy).not.toHaveBeenCalled();

    // Multi-step agent continuation when plan tool was already completed in history unlocks project tools
    const step2Encoder = new TextEncoder();

    const step2ToolStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          step2Encoder.encode(
            `data: ${JSON.stringify({
              id: 'ds-step2',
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
                        id: 'call_read_1',
                        type: 'function',
                        function: { name: 'project_read_file', arguments: '{"path":"src/App.tsx"}' },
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
          step2Encoder.encode(
            `data: ${JSON.stringify({
              id: 'ds-step2',
              object: 'chat.completion.chunk',
              model: 'deepseek-flash',
              choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
              usage: { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 },
            })}\n\n`,
          ),
        );
        controller.enqueue(step2Encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });
    fetchMock.mockResolvedValueOnce(
      new Response(step2ToolStream, { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } }),
    );

    const step2Res = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: 'sb-orixproj-auth-token=alice-jwt',
        },
        body: JSON.stringify({
          chatMode: 'build',
          agentMode: true,
          maxLLMSteps: 1,
          messages: [
            { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Inspect and fix App.tsx' }] },
            {
              id: 'a1',
              role: 'assistant',
              parts: [
                {
                  type: 'tool-agent_plan',
                  toolCallId: 'call_p1',
                  state: 'output-available',
                  input: {
                    goal: 'Inspect App.tsx',
                    steps: ['Read App.tsx'],
                    criteria: [{ id: 'c1', description: 'Read file' }],
                    requiresPreview: false,
                  },
                  output: {
                    plan: {
                      goal: 'Inspect App.tsx',
                      steps: ['Read App.tsx'],
                      criteria: [{ id: 'c1', description: 'Read file' }],
                      requiresPreview: false,
                    },
                  },
                },
              ],
            },
          ],
        }),
      }),
      { requestContext: createTestContext() },
    )) as Response;

    expect(step2Res.status).toBe(200);
    await step2Res.text();

    const step2Payload = JSON.parse(String(fetchMock.mock.calls[2][1]?.body)) as {
      model?: string;
      thinking?: unknown;
      tools?: Array<{ function: { name: string } }>;
    };
    expect(step2Payload.model).toBe('deepseek-flash');
    expect(step2Payload.thinking).toEqual({ type: 'disabled' });
    expect(step2Payload.tools?.some((t) => t.function.name === 'project_read_file')).toBe(true);
  });

  it('16F. S1-08C enforces deepseek-flash, explicit non-thinking, blocks retired deepseek-chat overrides, and rejects incompatible Qwen regions', async () => {
    // 1) Stale env `DEEPSEEK_MODEL=deepseek-chat` and Mainland Qwen URL `dashscope.aliyuncs.com` must never be selected
    const targets = resolveGatewayTargets({
      DEEPSEEK_API_KEY: DEEPSEEK_SENTINEL_KEY,
      DEEPSEEK_MODEL: 'deepseek-chat',
      QWEN_API_KEY: QWEN_SENTINEL_KEY,
      QWEN_BASE_URL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    });
    expect(targets).toHaveLength(1);
    expect(targets[0]).toMatchObject({ providerId: 'deepseek', modelId: 'deepseek-flash' });

    // Workspace-specific Singapore URL is accepted only when explicitly opted-in via ORIX_AI_PROVIDER_ORDER
    const defaultWithQwenEnv = resolveGatewayTargets({
      DEEPSEEK_API_KEY: DEEPSEEK_SENTINEL_KEY,
      QWEN_API_KEY: QWEN_SENTINEL_KEY,
      QWEN_BASE_URL: 'https://ws-prod.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1',
    });
    expect(defaultWithQwenEnv).toHaveLength(1);
    expect(defaultWithQwenEnv[0].providerId).toBe('deepseek');

    const sgTargets = resolveGatewayTargets({
      ORIX_AI_PROVIDER_ORDER: 'deepseek,qwen',
      DEEPSEEK_API_KEY: DEEPSEEK_SENTINEL_KEY,
      QWEN_API_KEY: QWEN_SENTINEL_KEY,
      QWEN_BASE_URL: 'https://ws-prod.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1',
    });
    expect(sgTargets.find((t) => t.providerId === 'qwen')).toMatchObject({
      modelId: 'qwen-turbo',
      baseUrl: 'https://ws-prod.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1',
    });

    // 2) Client attempting retired `deepseek-chat` in body & `[Model: deepseek-chat]` tag still routes to `deepseek-flash`
    fetchMock.mockResolvedValueOnce(
      Response.json({
        id: 'ds-llmcall',
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: 'Non-thinking answer' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 9, completion_tokens: 4, prompt_cache_hit_tokens: 2, total_tokens: 13 },
      }),
    );

    const llmRes = (await queryRoute(
      new Request('https://orix.dev/api/llmcall', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          Cookie: 'sb-orixproj-auth-token=alice-jwt',
        },
        body: JSON.stringify({
          model: 'deepseek-chat',
          provider: { name: 'Deepseek' },
          message: '[Model: deepseek-chat]\n\nCheck model',
          streamOutput: false,
        }),
      }),
      { requestContext: createTestContext({ DEEPSEEK_MODEL: 'deepseek-chat' }) },
    )) as Response;

    expect(llmRes.status).toBe(200);

    const llmPayload = JSON.parse(String(fetchMock.mock.calls[0][1]?.body)) as {
      model?: string;
      thinking?: unknown;
    };
    expect(llmPayload.model).toBe('deepseek-flash');
    expect(llmPayload.thinking).toEqual({ type: 'disabled' });
    expect(capturedUsage[0]).toMatchObject({
      endpoint: '/api/llmcall',
      provider: 'deepseek',
      model: 'deepseek-flash',
      cacheReadTokens: 2,
      status: 'success',
    });
  });

  describe('DeepSeek-only active provider requirements (no Qwen fallback by default)', () => {
    function setupMockCreditServiceRole(rpcCalls: Array<{ fn: string; args: Record<string, unknown> }>) {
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
          rpc: async (fn: string, args: Record<string, unknown>) => {
            rpcCalls.push({ fn, args });
            return {
              data: {
                status: 'success',
                reservation_id: 'res_deepseek_only_1',
                account_id: args.p_account_id ?? 'acc_1',
                user_id: args.p_user_id ?? userAlice.id,
                amount_reserved: args.p_amount ?? 2.5,
                amount_settled: args.p_actual_usage ?? 0.005,
                amount_refunded: 2.495,
                available_balance: 99.995,
                reserved_balance: 0,
                expires_at: '2026-12-03T06:00:00.000Z',
              },
              error: null,
            };
          },
        } as never;
      });
    }

    it('uses DeepSeek (`deepseek-flash`) as the sole default provider without requiring QWEN_API_KEY and disables Qwen when absent', () => {
      const onlyDeepSeekEnv = { DEEPSEEK_API_KEY: DEEPSEEK_SENTINEL_KEY };
      expect(validateGatewayConfiguration(onlyDeepSeekEnv)).toEqual({
        valid: true,
        configuredProviders: ['deepseek'],
      });
      expect(resolveGatewayTargets(onlyDeepSeekEnv)).toEqual([
        expect.objectContaining({
          providerId: 'deepseek',
          modelId: 'deepseek-flash',
          baseUrl: 'https://api.deepseek.com',
          apiKey: DEEPSEEK_SENTINEL_KEY,
        }),
      ]);

      // Default policy ignores stray QWEN_API_KEY so another provider is never silently called
      const defaultIgnoresQwen = resolveGatewayTargets({
        DEEPSEEK_API_KEY: DEEPSEEK_SENTINEL_KEY,
        QWEN_API_KEY: QWEN_SENTINEL_KEY,
      });
      expect(defaultIgnoresQwen.map((t) => t.providerId)).toEqual(['deepseek']);

      // Even if ORIX_AI_PROVIDER_ORDER lists Qwen, missing QWEN_API_KEY keeps Qwen disabled
      const optInWithoutQwenKey = resolveGatewayTargets({
        ORIX_AI_PROVIDER_ORDER: 'deepseek,qwen',
        DEEPSEEK_API_KEY: DEEPSEEK_SENTINEL_KEY,
      });
      expect(optInWithoutQwenKey.map((t) => t.providerId)).toEqual(['deepseek']);
    });

    it('succeeds end-to-end on DeepSeek with streaming, file context, tool calls, telemetry, and ORIX credit settlement', async () => {
      const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
      setupMockCreditServiceRole(rpcCalls);

      fetchMock.mockResolvedValueOnce(
        buildOpenAISseResponse(['Updated App cleanly.'], {
          prompt_tokens: 120,
          completion_tokens: 45,
          total_tokens: 165,
          prompt_cache_hit_tokens: 20,
        }),
      );

      const res = (await queryRoute(
        new Request('https://orix.dev/api/chat', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://orix.dev',
            Cookie: 'sb-orixproj-auth-token=alice-jwt',
          },
          body: JSON.stringify({
            chatMode: 'build',
            agentMode: false,
            files: {
              '/home/project/src/App.tsx': {
                type: 'file',
                content: 'export function App() { return <div>ORIX</div>; }',
                isBinary: false,
              },
            },
            messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Update App component' }] }],
          }),
        }),
        {
          requestContext: createTestContext({
            SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test_role_key',
            ORIX_ENFORCE_CREDITS: 'true',
          }),
        },
      )) as Response;

      expect(res.status).toBe(200);

      const sse = await res.text();
      expect(extractSseTextContent(sse)).toBe('Updated App cleanly.');
      expect(sse).toContain('"type":"data-usage"');

      expect(fetchMock).toHaveBeenCalledTimes(1);

      const [calledUrl, init] = fetchMock.mock.calls[0];
      expect(String(calledUrl)).toBe('https://api.deepseek.com/chat/completions');

      const payload = JSON.parse(String(init?.body)) as {
        model: string;
        tools?: Array<{ function: { name: string } }>;
      };
      expect(payload.model).toBe('deepseek-flash');
      expect(payload.tools?.some((t) => t.function.name === 'project_read_file')).toBe(true);

      expect(rpcCalls.map((c) => c.fn)).toContain('reserve_credits');
      expect(rpcCalls.map((c) => c.fn)).toContain('settle_credit_reservation');
      expect(rpcCalls.map((c) => c.fn)).not.toContain('cancel_credit_reservation');
      expect(capturedUsage[0]).toMatchObject({
        provider: 'deepseek',
        model: 'deepseek-flash',
        fallbackUsed: false,
        status: 'success',
        inputTokens: 120,
        outputTokens: 45,
      });
    });

    it('returns a clear 503 error and cancels reserved credits when DEEPSEEK_API_KEY is missing (no QWEN_API_KEY required)', async () => {
      const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
      setupMockCreditServiceRole(rpcCalls);

      const llmRes = (await queryRoute(
        new Request('https://orix.dev/api/llmcall', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://orix.dev',
            Cookie: 'sb-orixproj-auth-token=alice-jwt',
          },
          body: JSON.stringify({ message: 'Generate schema', streamOutput: false }),
        }),
        {
          requestContext: createTestContext({
            DEEPSEEK_API_KEY: '',
            SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test_role_key',
            ORIX_ENFORCE_CREDITS: 'true',
          }),
        },
      )) as Response;

      expect(llmRes.status).toBe(503);

      const body = (await llmRes.json()) as { error: boolean; message: string; provider: string };
      expect(body).toMatchObject({ error: true, provider: 'ORIX AI' });
      expect(body.message).toContain('ORIX AI service is not configured');
      expect(fetchMock).not.toHaveBeenCalled();
      expect(rpcCalls.map((c) => c.fn)).toContain('reserve_credits');
      expect(rpcCalls.map((c) => c.fn)).toContain('cancel_credit_reservation');
    });

    it('returns 401 without calling another provider and redacts secrets on invalid DEEPSEEK_API_KEY', async () => {
      const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
      setupMockCreditServiceRole(rpcCalls);

      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      fetchMock.mockResolvedValueOnce(
        Response.json(
          { error: { message: `Authentication Fails: ${DEEPSEEK_SENTINEL_KEY}`, type: 'authentication_error' } },
          { status: 401 },
        ),
      );

      const res = (await queryRoute(
        new Request('https://orix.dev/api/llmcall', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://orix.dev',
            Cookie: 'sb-orixproj-auth-token=alice-jwt',
          },
          body: JSON.stringify({ message: 'Ping', streamOutput: false }),
        }),
        {
          requestContext: createTestContext({
            QWEN_API_KEY: QWEN_SENTINEL_KEY,
            SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test_role_key',
            ORIX_ENFORCE_CREDITS: 'true',
          }),
        },
      )) as Response;

      expect(res.status).toBe(401);

      const rawJson = JSON.stringify(await res.json());
      expect(rawJson).toContain('authentication failed');
      expect(rawJson).not.toContain(DEEPSEEK_SENTINEL_KEY);
      expect(rawJson.toLowerCase()).not.toContain('deepseek');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(rpcCalls.map((c) => c.fn)).toContain('cancel_credit_reservation');

      const allLoggedText = [...consoleErrorSpy.mock.calls, ...consoleWarnSpy.mock.calls].flat().join(' ');
      expect(allLoggedText).not.toContain(DEEPSEEK_SENTINEL_KEY);
    });

    it('returns a clear non-user-402 error on DeepSeek HTTP 402 Insufficient Balance, cancels ORIX credits, and never calls another provider', async () => {
      const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
      setupMockCreditServiceRole(rpcCalls);

      fetchMock.mockResolvedValueOnce(
        Response.json(
          {
            error: {
              message: 'Insufficient Balance',
              type: 'insufficient_balance_error',
              code: 'insufficient_balance',
            },
          },
          { status: 402 },
        ),
      );

      const llmRes = (await queryRoute(
        new Request('https://orix.dev/api/llmcall', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://orix.dev',
            Cookie: 'sb-orixproj-auth-token=alice-jwt',
          },
          body: JSON.stringify({ message: 'Run task', streamOutput: false }),
        }),
        {
          requestContext: createTestContext({
            QWEN_API_KEY: QWEN_SENTINEL_KEY,
            SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test_role_key',
            ORIX_ENFORCE_CREDITS: 'true',
          }),
        },
      )) as Response;

      expect(llmRes.status).toBe(503);

      const body = (await llmRes.json()) as { error: boolean; message: string; statusCode: number };
      expect(body.error).toBe(true);
      expect(body.statusCode).toBe(503);
      expect(body.message).toContain('balance limit');
      expect(body.message.toLowerCase()).not.toContain('deepseek');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(rpcCalls.map((c) => c.fn)).toContain('cancel_credit_reservation');

      // Also verify /api/chat streaming path returns user-friendly error chunk on DeepSeek 402 without falling back
      fetchMock.mockReset();
      fetchMock.mockResolvedValueOnce(
        Response.json(
          {
            error: {
              message: 'Insufficient Balance',
              type: 'insufficient_balance_error',
              code: 'insufficient_balance',
            },
          },
          { status: 402 },
        ),
      );

      const chatRes = (await queryRoute(
        new Request('https://orix.dev/api/chat', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://orix.dev',
            Cookie: 'sb-orixproj-auth-token=alice-jwt',
          },
          body: JSON.stringify({
            chatMode: 'discuss',
            messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Hi' }] }],
          }),
        }),
        {
          requestContext: createTestContext({
            QWEN_API_KEY: QWEN_SENTINEL_KEY,
            SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test_role_key',
            ORIX_ENFORCE_CREDITS: 'true',
          }),
        },
      )) as Response;

      expect(chatRes.status).toBe(200);

      const sse = await chatRes.text();
      expect(sse).toContain('"type":"error"');
      expect(sse).toContain('balance limit');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('fails cleanly on DeepSeek 503/429 provider failure without falling back to Qwen when QWEN_API_KEY is absent', async () => {
      const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
      setupMockCreditServiceRole(rpcCalls);

      fetchMock.mockResolvedValueOnce(
        Response.json({ error: { message: 'DeepSeek service unavailable' } }, { status: 503 }),
      );

      const res = (await queryRoute(
        new Request('https://orix.dev/api/llmcall', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://orix.dev',
            Cookie: 'sb-orixproj-auth-token=alice-jwt',
          },
          body: JSON.stringify({ message: 'Summarize', streamOutput: false }),
        }),
        {
          requestContext: createTestContext({
            SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test_role_key',
            ORIX_ENFORCE_CREDITS: 'true',
          }),
        },
      )) as Response;

      expect(res.status).toBe(503);

      const json = (await res.json()) as { error: boolean; message: string; provider: string };
      expect(json).toMatchObject({
        error: true,
        provider: 'ORIX AI',
        message: 'ORIX AI is temporarily unavailable. Please try again.',
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(String(fetchMock.mock.calls[0][0])).toBe('https://api.deepseek.com/chat/completions');
      expect(rpcCalls.map((c) => c.fn)).toContain('cancel_credit_reservation');
      expect(capturedUsage[0]).toMatchObject({
        provider: 'deepseek',
        fallbackUsed: false,
        status: 'error',
      });
    });

    it('enforces documented managed model output and context limits', () => {
      expect(GATEWAY_PROVIDER_DEFINITIONS.deepseek).toMatchObject({
        defaultModel: 'deepseek-flash',
        maxContextTokens: 1_000_000,
        maxOutputTokens: 16_384,
      });
      expect(GATEWAY_PROVIDER_DEFINITIONS.qwen).toMatchObject({
        defaultModel: 'qwen-turbo',
        maxContextTokens: 1_000_000,
        maxOutputTokens: 8_192,
      });
      expect(GATEWAY_PROVIDER_DEFINITIONS.anthropic).toMatchObject({
        defaultModel: 'claude-3-5-sonnet-20241022',
        disabled: true,
        maxContextTokens: 200_000,
        maxOutputTokens: 8_192,
      });
      expect(GATEWAY_PROVIDER_DEFINITIONS.moonshot).toMatchObject({
        defaultModel: 'kimi-latest',
        disabled: true,
        maxContextTokens: 128_000,
        maxOutputTokens: 8_192,
      });
      expect(GATEWAY_PROVIDER_DEFINITIONS.zai).toMatchObject({
        defaultModel: 'glm-4.6',
        maxContextTokens: 200_000,
        maxOutputTokens: 16_384,
      });
    });

    it('returns DeepSeek only when only DEEPSEEK_API_KEY is configured, and skips disabled defaults unless explicitly overridden', () => {
      for (const policy of ['mvp_default', 'tier_1', 'tier_2', 'tier_3'] as const) {
        const deepseekOnly = resolveGatewayTargets({ DEEPSEEK_API_KEY: DEEPSEEK_SENTINEL_KEY }, policy);
        expect(deepseekOnly.map((t) => `${t.providerId}:${t.modelId}`)).toEqual(['deepseek:deepseek-flash']);
      }

      const withRetiredKeys = resolveGatewayTargets(
        {
          DEEPSEEK_API_KEY: DEEPSEEK_SENTINEL_KEY,
          MOONSHOT_API_KEY: 'sk-moonshot-test',
          ANTHROPIC_API_KEY: 'sk-ant-test',
        },
        'tier_3',
      );
      expect(withRetiredKeys.map((t) => `${t.providerId}:${t.modelId}`)).toEqual(['deepseek:deepseek-flash']);

      const withExplicitActiveModels = resolveGatewayTargets(
        {
          DEEPSEEK_API_KEY: DEEPSEEK_SENTINEL_KEY,
          MOONSHOT_API_KEY: 'sk-moonshot-test',
          MOONSHOT_MODEL: 'kimi-k3.1-pro',
          ANTHROPIC_API_KEY: 'sk-ant-test',
          ANTHROPIC_MODEL: 'claude-sonnet-4-20250514',
        },
        'tier_3',
      );
      expect(withExplicitActiveModels.map((t) => `${t.providerId}:${t.modelId}`)).toEqual([
        'deepseek:deepseek-flash',
        'moonshot:kimi-k3.1-pro',
        'anthropic:claude-sonnet-4-20250514',
      ]);
    });

    it('uses 30s default connect timeout, 60s when thinking/reasoning is enabled, and never aborts a slow stream once first byte arrives', async () => {
      vi.useFakeTimers();

      try {
        fetchMock.mockImplementationOnce((_url, init) => {
          return new Promise((_resolve, reject) => {
            init?.signal?.addEventListener(
              'abort',
              () => reject(init.signal?.reason ?? new DOMException('Timed out', 'TimeoutError')),
              { once: true },
            );
          });
        });

        const nonReasoningPending = executeGatewayStream({
          userId: userAlice.id,
          endpoint: '/api/chat',
          sameProviderRetries: 0,
          serverEnv: { DEEPSEEK_API_KEY: DEEPSEEK_SENTINEL_KEY, ORIX_DEEPSEEK_THINKING: 'disabled' },
          createAttempt: ({ model, abortSignal }) =>
            aiStreamText({ model, prompt: 'test', maxRetries: 0, abortSignal }),
        });

        const nonReasoningOutcome = nonReasoningPending.catch((err: unknown) => err);

        await vi.advanceTimersByTimeAsync(29_500);
        expect(capturedUsage).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(600);
        await expect(nonReasoningOutcome).resolves.toMatchObject({ status: 504, code: 'timeout' });

        resetGatewayStateForTesting();
        capturedUsage.length = 0;

        fetchMock.mockImplementationOnce((_url, init) => {
          return new Promise((_resolve, reject) => {
            init?.signal?.addEventListener(
              'abort',
              () => reject(init.signal?.reason ?? new DOMException('Timed out', 'TimeoutError')),
              { once: true },
            );
          });
        });

        const thinkingPending = executeGatewayStream({
          userId: userAlice.id,
          endpoint: '/api/chat',
          tier: 3,
          sameProviderRetries: 0,
          serverEnv: {
            DEEPSEEK_API_KEY: DEEPSEEK_SENTINEL_KEY,
            ORIX_TIER_3_DEEPSEEK_THINKING: 'enabled',
          },
          createAttempt: ({ model, abortSignal }) =>
            aiStreamText({ model, prompt: 'test', maxRetries: 0, abortSignal }),
        });

        const thinkingOutcome = thinkingPending.catch((err: unknown) => err);

        await vi.advanceTimersByTimeAsync(35_000);
        expect(capturedUsage).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(26_000);
        await expect(thinkingOutcome).resolves.toMatchObject({ status: 504, code: 'timeout' });

        // Slow stream that emits first chunk within connectTimeoutMs (20ms < 50ms) and finishes at 120ms succeeds
        fetchMock.mockImplementationOnce(() => {
          const encoder = new TextEncoder();

          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              setTimeout(() => {
                controller.enqueue(
                  encoder.encode(
                    `data: ${JSON.stringify({
                      id: 'slow-1',
                      object: 'chat.completion.chunk',
                      model: 'deepseek-flash',
                      choices: [{ index: 0, delta: { role: 'assistant', content: 'First ' }, finish_reason: null }],
                    })}\n\n`,
                  ),
                );
              }, 20);
              setTimeout(() => {
                controller.enqueue(
                  encoder.encode(
                    `data: ${JSON.stringify({
                      id: 'slow-1',
                      object: 'chat.completion.chunk',
                      model: 'deepseek-flash',
                      choices: [{ index: 0, delta: { content: 'Second' }, finish_reason: null }],
                    })}\n\n`,
                  ),
                );
                controller.enqueue(
                  encoder.encode(
                    `data: ${JSON.stringify({
                      id: 'slow-1',
                      object: 'chat.completion.chunk',
                      model: 'deepseek-flash',
                      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
                    })}\n\n`,
                  ),
                );
                controller.enqueue(encoder.encode('data: [DONE]\n\n'));
                controller.close();
              }, 120);
            },
          });

          return Promise.resolve(
            new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } }),
          );
        });

        const slowExecPromise = executeGatewayStream({
          userId: userAlice.id,
          endpoint: '/api/chat',
          connectTimeoutMs: 50,
          serverEnv: { DEEPSEEK_API_KEY: DEEPSEEK_SENTINEL_KEY },
          createAttempt: ({ model, abortSignal }) =>
            aiStreamText({ model, prompt: 'test', maxRetries: 0, abortSignal }),
        });

        await vi.advanceTimersByTimeAsync(25);

        const slowExec = await slowExecPromise;
        const slowReader = slowExec.textStream.getReader();

        let slowCollected = '';

        const readAllPromise = (async () => {
          while (true) {
            const { done, value } = await slowReader.read();

            if (done) {
              break;
            }

            slowCollected += value;
          }
        })();
        await vi.advanceTimersByTimeAsync(110);
        await readAllPromise;
        expect(slowCollected).toBe('First Second');
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
