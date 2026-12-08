import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatImpl } from '~/components/chat/Chat.client';

const { mockProjectToolCall } = vi.hoisted(() => ({
  mockProjectToolCall: vi.fn(async () => ({ written: true, path: 'src/App.tsx' })),
}));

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

vi.mock('~/lib/runtime/projectMcp', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~/lib/runtime/projectMcp')>();
  return {
    ...actual,
    callProjectMcpTool: mockProjectToolCall,
  };
});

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

describe('Client turnId lifecycle in Chat.client.tsx', () => {
  const originalFetch = globalThis.fetch;

  let capturedBodies: Array<Record<string, unknown>> = [];

  beforeEach(() => {
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class ResizeObserver {
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = vi.fn();
      };
    }

    capturedBodies = [];
    mockProjectToolCall.mockClear();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('captures turnId from response, sends it ONLY on automatic tool continuations, and clears it on a new user message', async () => {
    let callIndex = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('/api/chat') && init?.method?.toUpperCase() === 'POST') {
        const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
        capturedBodies.push(body);
        callIndex += 1;

        if (callIndex === 1) {
          // Turn 1 initial response: emits turnId and a safe client project_write_file tool call
          const sse = [
            `data: ${JSON.stringify({ type: 'start', messageId: 'msg-a1' })}`,
            `data: ${JSON.stringify({ type: 'data-turn', data: { turnId: 'turn-uuid-1111', status: 'active' }, transient: true })}`,
            `data: ${JSON.stringify({ type: 'start-step' })}`,
            `data: ${JSON.stringify({ type: 'tool-input-available', toolCallId: 'tc_write_1', toolName: 'project_write_file', input: { path: 'src/App.tsx', content: 'export default 1;' } })}`,
            `data: ${JSON.stringify({ type: 'finish-step' })}`,
            `data: ${JSON.stringify({ type: 'finish' })}`,
            '',
          ].join('\n\n');

          return new Response(sse, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
          });
        }

        if (callIndex === 2) {
          // Automatic continuation finishes Turn 1 with text in a fresh step
          const sse = [
            `data: ${JSON.stringify({ type: 'start', messageId: 'msg-a1' })}`,
            `data: ${JSON.stringify({ type: 'start-step' })}`,
            `data: ${JSON.stringify({ type: 'text-start', id: 'txt-1' })}`,
            `data: ${JSON.stringify({ type: 'text-delta', id: 'txt-1', delta: 'App built cleanly.' })}`,
            `data: ${JSON.stringify({ type: 'text-end', id: 'txt-1' })}`,
            `data: ${JSON.stringify({ type: 'finish-step' })}`,
            `data: ${JSON.stringify({ type: 'finish' })}`,
            '',
          ].join('\n\n');

          return new Response(sse, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
          });
        }

        // Turn 2 (user manually sends a new prompt)
        const sse = [
          `data: ${JSON.stringify({ type: 'start', messageId: 'msg-a2' })}`,
          `data: ${JSON.stringify({ type: 'data-turn', data: { turnId: 'turn-uuid-2222', status: 'active' }, transient: true })}`,
          `data: ${JSON.stringify({ type: 'start-step' })}`,
          `data: ${JSON.stringify({ type: 'text-start', id: 'txt-2' })}`,
          `data: ${JSON.stringify({ type: 'text-delta', id: 'txt-2', delta: 'Added footer.' })}`,
          `data: ${JSON.stringify({ type: 'text-end', id: 'txt-2' })}`,
          `data: ${JSON.stringify({ type: 'finish-step' })}`,
          `data: ${JSON.stringify({ type: 'finish' })}`,
          '',
        ].join('\n\n');

        return new Response(sse, {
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

    // 1. User submits Turn 1
    fireEvent.change(screen.getByPlaceholderText('Build a web app that...'), {
      target: { value: 'Build a portfolio app' },
    });
    fireEvent.click(screen.getByTitle('Run prompt'));

    // Expect Request 1 (new turn: no turnId) + Request 2 (automatic tool continuation: has turnId 'turn-uuid-1111')
    await waitFor(() => expect(capturedBodies.length).toBeGreaterThanOrEqual(2), { timeout: 5000 });

    expect(capturedBodies[0].turnId).toBeUndefined();
    expect(capturedBodies[1].turnId).toBe('turn-uuid-1111');

    // 2. User sends a brand-new prompt -> turnId MUST be cleared (not 'turn-uuid-1111')
    const boxTextarea = await screen.findByPlaceholderText('What would you like to build with ORIX?');
    fireEvent.change(boxTextarea, { target: { value: 'Add a footer' } });
    fireEvent.keyDown(boxTextarea, { key: 'Enter', shiftKey: false });

    await waitFor(() => expect(capturedBodies.length).toBeGreaterThanOrEqual(3), { timeout: 5000 });
    expect(capturedBodies[2].turnId).toBeUndefined();
  });
});
