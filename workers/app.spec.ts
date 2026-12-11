import { afterEach, describe, expect, it, vi } from 'vitest';
import workerHandler from './app';
import * as adminModule from '~/lib/.server/supabase/admin';

const { mockRequestHandler } = vi.hoisted(() => ({
  mockRequestHandler: vi.fn(async (_req: Request, _ctx: unknown) => new Response('ok', { status: 200 })),
}));

vi.mock('virtual:react-router/server-build', () => ({}));

vi.mock('react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router')>();
  return {
    ...actual,
    createRequestHandler: vi.fn(() => mockRequestHandler),
  };
});

describe('Cloudflare Worker entrypoint (workers/app.ts)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    mockRequestHandler.mockClear();
  });

  it('derives clientAddress strictly from cf-connecting-ip and ignores x-forwarded-for', async () => {
    const req = new Request('https://orix.studio/api/chat', {
      headers: {
        'cf-connecting-ip': '203.0.113.55',
        'x-forwarded-for': '198.51.100.9',
      },
    });

    const ctx = { waitUntil: vi.fn(), passThroughOnException: vi.fn(), props: {} };
    await workerHandler.fetch(req as never, {} as Env, ctx as unknown as ExecutionContext);

    expect(mockRequestHandler).toHaveBeenCalledTimes(1);

    const passedContext = mockRequestHandler.mock.calls[0]?.[1] as {
      clientAddress?: string;
      cloudflare?: { ctx?: unknown };
    };
    expect(passedContext.clientAddress).toBe('203.0.113.55');
    expect(passedContext.cloudflare?.ctx).toBe(ctx);
  });

  it('scheduled invokes sweep_all_maintenance and logs counts on success', async () => {
    const rpcMock = vi.fn().mockResolvedValue({
      data: {
        status: 'ok',
        reservations_expired: 2,
        accounts_swept: 1,
        amount_refunded: 4,
        rate_limit_counters_deleted: 15,
        chat_turns_deleted: 3,
      },
      error: null,
    });
    vi.spyOn(adminModule, 'createServiceRoleSupabaseClient').mockReturnValue({ rpc: rpcMock } as never);

    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    expect(typeof workerHandler.scheduled).toBe('function');
    await expect(
      workerHandler.scheduled?.(
        { cron: '*/15 * * * *', scheduledTime: Date.now(), noRetry: vi.fn() } as unknown as ScheduledController,
        {} as Env,
        { waitUntil: vi.fn(), passThroughOnException: vi.fn(), props: {} } as unknown as ExecutionContext,
      ),
    ).resolves.toBeUndefined();

    expect(rpcMock).toHaveBeenCalledWith('sweep_all_maintenance');
    expect(infoSpy).toHaveBeenCalled();
  });

  it('scheduled catches and logs errors without throwing unhandled', async () => {
    const rpcMock = vi.fn().mockResolvedValue({
      data: null,
      error: { message: 'database unavailable' },
    });
    vi.spyOn(adminModule, 'createServiceRoleSupabaseClient').mockReturnValue({ rpc: rpcMock } as never);

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(
      workerHandler.scheduled?.(
        { cron: '*/15 * * * *', scheduledTime: Date.now(), noRetry: vi.fn() } as unknown as ScheduledController,
        {} as Env,
        { waitUntil: vi.fn(), passThroughOnException: vi.fn(), props: {} } as unknown as ExecutionContext,
      ),
    ).resolves.toBeUndefined();

    expect(errorSpy).toHaveBeenCalled();
  });
});
