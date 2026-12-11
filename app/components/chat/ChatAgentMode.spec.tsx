import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import Cookies from 'js-cookie';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatImpl } from '~/components/chat/Chat.client';
import { chatId, chatMetadata } from '~/lib/persistence/useChatHistory';

vi.mock('react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router')>();

  return {
    ...actual,
    useSearchParams: () => [new URLSearchParams(), vi.fn()],
  };
});

let mockAutoSelectTemplate = false;

vi.mock('~/lib/hooks/useSettings', () => ({
  useSettings: () => ({
    activeProviders: [],
    promptId: 'default',
    autoSelectTemplate: mockAutoSelectTemplate,
    contextOptimizationEnabled: false,
  }),
}));

vi.mock('~/components/workbench/Workbench.client', () => ({
  Workbench: () => null,
}));

vi.mock('~/components/workbench/ExpoQrModal', () => ({
  ExpoQrModal: () => null,
}));

vi.mock('~/components/chat/Messages.client', () => ({
  Messages: () => null,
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

function clearAllCookies() {
  for (const name of Object.keys(Cookies.get())) {
    Cookies.remove(name);
    Cookies.remove(name, { path: '/' });
  }
}

function createChatProps() {
  return {
    initialMessages: [],
    archivedMessages: [],
    chatChanged: false,
    storeMessageHistory: vi.fn().mockResolvedValue(undefined),
    importChat: vi.fn().mockResolvedValue(undefined),
    exportChat: vi.fn(),
  };
}

describe('agentMode default, cookie persistence, and UI/API synchronization', () => {
  const originalFetch = globalThis.fetch;

  let capturedChatBodies: Array<Record<string, unknown>> = [];
  let capturedTemplateUrls: string[] = [];

  beforeEach(() => {
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      } as unknown as typeof ResizeObserver;
    }

    clearAllCookies();
    sessionStorage.clear();
    chatId.set(undefined);
    chatMetadata.set(undefined);
    mockAutoSelectTemplate = false;
    capturedChatBodies = [];
    capturedTemplateUrls = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('/api/github-template')) {
        capturedTemplateUrls.push(url);

        return new Response(
          JSON.stringify([
            { name: 'package.json', path: 'package.json', content: '{"name":"vite-starter"}' },
            { name: 'index.html', path: 'index.html', content: '<html></html>' },
          ]),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }

      if (url.includes('/api/chat') && init?.method?.toUpperCase() === 'POST') {
        const parsed = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
        capturedChatBodies.push(parsed);

        return new Response('data: {"type":"start"}\n\ndata: {"type":"finish"}\n\n', {
          status: 200,
          headers: {
            'Content-Type': 'text/event-stream',
            'x-vercel-ai-ui-message-stream': 'v1',
          },
        });
      }

      return new Response('{}', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    clearAllCookies();
    sessionStorage.clear();
    chatId.set(undefined);
    chatMetadata.set(undefined);
  });

  it('defaults to Agent on fresh /studio even when a stale agentMode=false cookie is present', async () => {
    Cookies.set('agentMode', 'false');

    render(<ChatImpl {...createChatProps()} />);

    const modeButton = screen.getByTitle('Toggle Agent / Discuss Mode');
    expect(modeButton.textContent).toContain('Agent');

    const textarea = screen.getByPlaceholderText('Build a web app that...');
    fireEvent.change(textarea, { target: { value: 'Build a landing page' } });
    fireEvent.click(screen.getByTitle('Run prompt'));

    await waitFor(() => expect(capturedChatBodies.length).toBeGreaterThanOrEqual(1));

    expect(capturedChatBodies[0].agentMode).toBe(true);
    expect(capturedChatBodies[0].chatMode).toBe('build');
  });

  it('switching to Discuss within a chat keeps Discuss for that chat only without setting agentMode=false cookie, and a new chat starts in Agent', async () => {
    chatId.set('chat-session-1');

    const storedMessages = [
      { id: 'u-prev', role: 'user', parts: [{ type: 'text', text: 'Initial message' }] },
      { id: 'a-prev', role: 'assistant', parts: [{ type: 'text', text: 'Initial reply' }] },
    ] as any[];

    const chat1 = render(<ChatImpl {...createChatProps()} initialMessages={storedMessages} />);

    // Open in-chat mode menu and switch to Discuss
    const agentTrigger = screen.getByTitle('Agent Mode');
    fireEvent.pointerDown(agentTrigger, { button: 0, ctrlKey: false });
    fireEvent.click(agentTrigger);

    const discussOption = await screen.findByRole('menuitem', { name: /Discuss/i });
    fireEvent.click(discussOption);

    expect(screen.getByTitle('Discuss Mode')).toBeDefined();
    expect(Cookies.get('agentMode')).toBeUndefined();

    const chatTextarea = screen.getByPlaceholderText('What would you like to discuss with ORIX AI?');
    fireEvent.change(chatTextarea, { target: { value: 'Explain this layout' } });
    fireEvent.keyDown(chatTextarea, { key: 'Enter', shiftKey: false });

    await waitFor(() => expect(capturedChatBodies.length).toBeGreaterThanOrEqual(1));
    expect(capturedChatBodies[0].agentMode).toBe(false);
    expect(capturedChatBodies[0].chatMode).toBe('discuss');

    // Opening a fresh /studio chat afterwards must start in Agent
    chat1.unmount();
    chatId.set(undefined);
    chatMetadata.set(undefined);

    render(<ChatImpl {...createChatProps()} />);

    const newChatToggle = screen.getByTitle('Toggle Agent / Discuss Mode');
    expect(newChatToggle.textContent).toContain('Agent');

    const freshTextarea = screen.getByPlaceholderText('Build a web app that...');
    fireEvent.change(freshTextarea, { target: { value: 'Build a todo app' } });
    fireEvent.click(screen.getByTitle('Run prompt'));

    await waitFor(() => expect(capturedChatBodies.length).toBeGreaterThanOrEqual(2));
    expect(capturedChatBodies[1].agentMode).toBe(true);
    expect(capturedChatBodies[1].chatMode).toBe('build');
  });

  it('reopening an existing chat restores its stored mode from metadata or sessionStorage, or defaults to Agent when unknown', async () => {
    const existingMessages = [
      { id: 'u-1', role: 'user', parts: [{ type: 'text', text: 'Hello' }] },
      { id: 'a-1', role: 'assistant', parts: [{ type: 'text', text: 'Hi' }] },
    ] as any[];

    // 1. Reopen chat-A that persisted Discuss mode in chatMetadata
    chatId.set('chat-a');
    chatMetadata.set({ gitUrl: '', agentMode: false } as any);

    const viewA = render(<ChatImpl {...createChatProps()} initialMessages={existingMessages} />);
    expect(screen.getByTitle('Discuss Mode')).toBeDefined();
    viewA.unmount();

    // 2. Reopen chat-B whose mode is unknown (no metadata.agentMode, no sessionStorage) -> defaults to Agent even with stale cookie
    Cookies.set('agentMode', 'false');
    chatId.set('chat-b');
    chatMetadata.set(undefined);

    const viewB = render(<ChatImpl {...createChatProps()} initialMessages={existingMessages} />);
    expect(screen.getByTitle('Agent Mode')).toBeDefined();

    // Switch chat-B to Discuss, then simulate reload of chat-B (sessionStorage preserves chat-B's mode without touching cookie)
    const triggerB = screen.getByTitle('Agent Mode');
    fireEvent.pointerDown(triggerB, { button: 0, ctrlKey: false });
    fireEvent.click(triggerB);
    fireEvent.click(await screen.findByRole('menuitem', { name: /Discuss/i }));
    viewB.unmount();

    chatMetadata.set(undefined);

    const reloadedB = render(<ChatImpl {...createChatProps()} initialMessages={existingMessages} />);
    expect(screen.getByTitle('Discuss Mode')).toBeDefined();
    reloadedB.unmount();
  });

  it('skips autoSelectTemplate in Discuss mode (no GitHub template request and no inflated payload)', async () => {
    mockAutoSelectTemplate = true;

    render(<ChatImpl {...createChatProps()} />);
    fireEvent.click(screen.getByTitle('Toggle Agent / Discuss Mode'));

    const textarea = screen.getByPlaceholderText('Build a web app that...');
    fireEvent.change(textarea, { target: { value: 'Build a React Vite dashboard app' } });
    fireEvent.click(screen.getByTitle('Run prompt'));

    await waitFor(() => expect(capturedChatBodies.length).toBeGreaterThanOrEqual(1));

    expect(capturedTemplateUrls).toEqual([]);
    expect(capturedChatBodies[0].chatMode).toBe('discuss');
    expect(capturedChatBodies[0].agentMode).toBe(false);

    const sentMessages = capturedChatBodies[0].messages as Array<{ role?: string; parts?: Array<{ text?: string }> }>;
    expect(sentMessages).toHaveLength(1);

    const serializedPayload = JSON.stringify(sentMessages);
    expect(serializedPayload).toContain('Build a React Vite dashboard app');
    expect(serializedPayload).not.toContain('imported-files');
    expect(serializedPayload).not.toContain('Now that the Template is imported');
  });

  it('shows Discuss inline notice when in Discuss mode, hides it in Agent, and Switch to Agent restores Agent mode', () => {
    render(<ChatImpl {...createChatProps()} />);
    fireEvent.click(screen.getByTitle('Toggle Agent / Discuss Mode'));

    expect(
      screen.getByText("Discuss mode answers questions but doesn't write code. Switch to Agent to build."),
    ).toBeDefined();

    const switchButton = screen.getByRole('button', { name: 'Switch to Agent' });
    fireEvent.click(switchButton);

    expect(Cookies.get('agentMode')).toBeUndefined();
    expect(screen.getByTitle('Toggle Agent / Discuss Mode').textContent).toContain('Agent');
    expect(
      screen.queryByText("Discuss mode answers questions but doesn't write code. Switch to Agent to build."),
    ).toBeNull();
  });
});
