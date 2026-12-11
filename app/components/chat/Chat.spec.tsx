import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { UIMessage } from 'ai';
import React from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatImpl } from '~/components/chat/Chat.client';

vi.mock('react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router')>();

  return {
    ...actual,
    useSearchParams: () => [new URLSearchParams(), vi.fn()],
  };
});

vi.mock('~/lib/hooks/useSettings', () => ({
  useSettings: () => ({
    activeProviders: [],
    promptId: 'default',
    autoSelectTemplate: false,
    contextOptimizationEnabled: false,
  }),
}));

vi.mock('~/components/workbench/Workbench.client', () => ({
  Workbench: () => null,
}));

vi.mock('~/components/workbench/ExpoQrModal', () => ({
  ExpoQrModal: () => null,
}));

vi.mock('~/components/sidebar/Menu.client', () => ({
  Menu: () => null,
}));

vi.mock('~/components/sidebar/OrixSidebar', () => ({
  OrixSidebar: () => null,
}));

vi.mock('~/components/header/OrixHeader', () => ({
  OrixHeader: () => null,
}));

vi.mock('~/components/chat/SupabaseConnection', () => ({
  SupabaseConnection: () => null,
}));

describe('ChatImpl snapshot restore guard', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class ResizeObserver {
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = vi.fn();
      };
    }
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('does not call stop() or overwrite live messages when the active chat re-emits initialMessages during streaming', async () => {
    let abortCount = 0;
    let releaseStream!: () => void;

    const streamGate = new Promise<void>((resolve) => {
      releaseStream = resolve;
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('/api/chat') && init?.method?.toUpperCase() === 'POST') {
        init.signal?.addEventListener('abort', () => {
          abortCount += 1;
          releaseStream();
        });

        const encoder = new TextEncoder();

        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ type: 'start', messageId: 'msg-live-assistant' })}\n\n`),
            );
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'start-step' })}\n\n`));
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'text-start', id: 'txt-live' })}\n\n`));
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ type: 'text-delta', id: 'txt-live', delta: 'Building lipstick landing page...' })}\n\n`,
              ),
            );

            await streamGate;

            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'text-end', id: 'txt-live' })}\n\n`));
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'finish-step' })}\n\n`));
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'finish' })}\n\n`));
            controller.close();
          },
        });

        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
        });
      }

      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    const storeMessageHistory = vi.fn().mockResolvedValue(undefined);
    const importChat = vi.fn().mockResolvedValue(undefined);
    const exportChat = vi.fn();

    const { rerender } = render(
      <MemoryRouter>
        <ChatImpl
          initialMessages={[]}
          archivedMessages={[]}
          chatChanged={false}
          storeMessageHistory={storeMessageHistory}
          importChat={importChat}
          exportChat={exportChat}
        />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByPlaceholderText('Build a web app that...'), {
      target: { value: 'Make a lipstick brand website' },
    });
    fireEvent.click(screen.getByTitle('Run prompt'));

    await waitFor(() => expect(screen.getByText(/Building lipstick landing page/)).toBeTruthy());

    // Simulate useChatHistory re-emitting a restored stub while the fresh session is actively streaming.
    const staleRestoreStubs: UIMessage[] = [
      {
        id: 'stub-1',
        role: 'assistant',
        parts: [{ type: 'text', text: 'Bolt restored this chat from a snapshot.' }],
      },
    ];

    rerender(
      <MemoryRouter>
        <ChatImpl
          initialMessages={staleRestoreStubs}
          archivedMessages={[]}
          chatChanged={false}
          storeMessageHistory={storeMessageHistory}
          importChat={importChat}
          exportChat={exportChat}
        />
      </MemoryRouter>,
    );

    expect(abortCount).toBe(0);
    expect(screen.getByText(/Make a lipstick brand website/)).toBeTruthy();
    expect(screen.getByText(/Building lipstick landing page/)).toBeTruthy();
    expect(screen.queryByText(/Bolt restored this chat from a snapshot/)).toBeNull();

    releaseStream();
  });

  it('does not send defaultDesignScheme on initial /api/chat requests when no custom palette was chosen', async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('/api/chat') && init?.method?.toUpperCase() === 'POST') {
        const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
        capturedBodies.push(body);

        const encoder = new TextEncoder();

        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ type: 'start', messageId: 'msg-scheme' })}\n\n`),
            );
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'start-step' })}\n\n`));
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'text-start', id: 'txt-s' })}\n\n`));
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ type: 'text-delta', id: 'txt-s', delta: 'OK' })}\n\n`),
            );
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'text-end', id: 'txt-s' })}\n\n`));
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'finish-step' })}\n\n`));
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'finish' })}\n\n`));
            controller.close();
          },
        });

        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
        });
      }

      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    render(
      <MemoryRouter>
        <ChatImpl
          initialMessages={[]}
          archivedMessages={[]}
          chatChanged={false}
          storeMessageHistory={vi.fn().mockResolvedValue(undefined)}
          importChat={vi.fn().mockResolvedValue(undefined)}
          exportChat={vi.fn()}
        />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByPlaceholderText('Build a web app that...'), {
      target: { value: 'Build a warm espresso coffee shop website' },
    });
    fireEvent.click(screen.getByTitle('Run prompt'));

    await waitFor(() => expect(capturedBodies.length).toBeGreaterThanOrEqual(1));
    expect(capturedBodies[0].designScheme).toBeUndefined();
  });
});
