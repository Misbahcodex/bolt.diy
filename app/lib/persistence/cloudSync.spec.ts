import type { UIMessage } from 'ai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockMessages: UIMessage[] = [
  {
    id: 'm1',
    role: 'user',
    parts: [{ type: 'text', text: 'Build a coffee shop website' }],
  },
];

describe('syncProjectToCloud serialization', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('window', {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    globalThis.fetch = originalFetch;
  });

  it('serializes concurrent syncs for the same localId and sends updated expectedVersion so no 409 occurs', async () => {
    let serverVersion = 0;
    let inFlight = 0;
    let maxConcurrent = 0;

    const sentExpectedVersions: Array<number | undefined> = [];
    const deferredResponses: Array<() => void> = [];

    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      inFlight += 1;
      maxConcurrent = Math.max(maxConcurrent, inFlight);

      const body = JSON.parse(String(init?.body ?? '{}')) as { expectedVersion?: number };
      sentExpectedVersions.push(body.expectedVersion);

      await new Promise<void>((resolve) => {
        deferredResponses.push(resolve);
      });

      inFlight -= 1;

      if (serverVersion > 0 && body.expectedVersion !== serverVersion) {
        return new Response(JSON.stringify({ error: 'Project version conflict' }), {
          status: 409,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      serverVersion += 1;

      return new Response(JSON.stringify({ project: { id: 'cloud-1', version: serverVersion } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const { syncProjectToCloud } = await import('./cloudSync');

    const p1 = syncProjectToCloud({ localId: 'chat-serial-1', title: 'Save 1', messages: mockMessages });
    const p2 = syncProjectToCloud({ localId: 'chat-serial-1', title: 'Save 2', messages: mockMessages });
    const p3 = syncProjectToCloud({ localId: 'chat-serial-1', title: 'Save 3', messages: mockMessages });

    // Wait a tick and confirm only Save 1 entered fetch so far.
    await vi.waitFor(() => expect(deferredResponses.length).toBeGreaterThanOrEqual(1));
    expect(deferredResponses).toHaveLength(1);
    expect(maxConcurrent).toBe(1);

    deferredResponses[0]!();

    const r1 = await p1;

    await vi.waitFor(() => expect(deferredResponses.length).toBeGreaterThanOrEqual(2));
    deferredResponses[1]!();

    const r2 = await p2;

    await vi.waitFor(() => expect(deferredResponses.length).toBeGreaterThanOrEqual(3));
    deferredResponses[2]!();

    const r3 = await p3;

    expect([r1, r2, r3]).toEqual([
      { status: 'synced', version: 1 },
      { status: 'synced', version: 2 },
      { status: 'synced', version: 3 },
    ]);
    expect(sentExpectedVersions).toEqual([undefined, 1, 2]);
    expect(maxConcurrent).toBe(1);
  });

  it('still surfaces real 409 conflicts and does not deadlock the queue afterward', async () => {
    let attempt = 0;

    globalThis.fetch = vi.fn(async () => {
      attempt += 1;

      if (attempt === 1) {
        return new Response(JSON.stringify({ error: 'conflict' }), {
          status: 409,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response(JSON.stringify({ project: { id: 'cloud-2', version: 5 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const { syncProjectToCloud } = await import('./cloudSync');

    const conflictResult = await syncProjectToCloud({
      localId: 'chat-conflict-1',
      title: 'S1',
      messages: mockMessages,
    });

    const recoveredResult = await syncProjectToCloud({
      localId: 'chat-conflict-1',
      title: 'S2',
      messages: mockMessages,
      forceOverwrite: true,
    });

    expect(conflictResult).toEqual({ status: 'conflict' });
    expect(recoveredResult).toEqual({ status: 'synced', version: 5 });
  });

  it('does not block syncs for different localIds behind each other', async () => {
    let inFlight = 0;
    let maxConcurrent = 0;

    const resolvers: Array<() => void> = [];

    globalThis.fetch = vi.fn(async () => {
      inFlight += 1;
      maxConcurrent = Math.max(maxConcurrent, inFlight);

      await new Promise<void>((resolve) => {
        resolvers.push(resolve);
      });

      inFlight -= 1;

      return new Response(JSON.stringify({ project: { id: 'cloud-x', version: 1 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const { syncProjectToCloud } = await import('./cloudSync');

    const pA = syncProjectToCloud({ localId: 'chat-A', title: 'A', messages: mockMessages });
    const pB = syncProjectToCloud({ localId: 'chat-B', title: 'B', messages: mockMessages });

    await vi.waitFor(() => expect(resolvers).toHaveLength(2));
    expect(maxConcurrent).toBe(2);

    resolvers.forEach((resolve) => resolve());

    await expect(Promise.all([pA, pB])).resolves.toEqual([
      { status: 'synced', version: 1 },
      { status: 'synced', version: 1 },
    ]);
  });
});
