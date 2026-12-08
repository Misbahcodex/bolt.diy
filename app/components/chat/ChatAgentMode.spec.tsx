import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import Cookies from 'js-cookie';
import React from 'react';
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

  beforeEach(() => {
    clearAllCookies();
    capturedChatBodies = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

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
  });

  it('defaults to Agent when no cookie is set and sends agentMode: true in /api/chat request body', async () => {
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

  it('switching to Discuss updates the UI label, saves the cookie, and sends agentMode: false in /api/chat', async () => {
    render(<ChatImpl {...createChatProps()} />);

    const modeButton = screen.getByTitle('Toggle Agent / Discuss Mode');
    expect(modeButton.textContent).toContain('Agent');

    fireEvent.click(modeButton);

    expect(modeButton.textContent).toContain('Discuss');
    expect(Cookies.get('agentMode')).toBe('false');

    const textarea = screen.getByPlaceholderText('Build a web app that...');
    fireEvent.change(textarea, { target: { value: 'Explain how routing works' } });
    fireEvent.click(screen.getByTitle('Run prompt'));

    await waitFor(() => expect(capturedChatBodies.length).toBeGreaterThanOrEqual(1));

    expect(capturedChatBodies[0].agentMode).toBe(false);
    expect(capturedChatBodies[0].chatMode).toBe('discuss');
  });

  it('persists Discuss choice across reload when agentMode cookie is set to false', async () => {
    const firstMount = render(<ChatImpl {...createChatProps()} />);

    fireEvent.click(screen.getByTitle('Toggle Agent / Discuss Mode'));
    expect(Cookies.get('agentMode')).toBe('false');

    firstMount.unmount();

    // Simulate page reload with persisted cookie
    render(<ChatImpl {...createChatProps()} />);

    const reloadedButton = screen.getByTitle('Toggle Agent / Discuss Mode');
    expect(reloadedButton.textContent).toContain('Discuss');

    const textarea = screen.getByPlaceholderText('Build a web app that...');
    fireEvent.change(textarea, { target: { value: 'Follow-up after reload' } });
    fireEvent.click(screen.getByTitle('Run prompt'));

    await waitFor(() => expect(capturedChatBodies.length).toBeGreaterThanOrEqual(1));

    expect(capturedChatBodies[0].agentMode).toBe(false);
    expect(capturedChatBodies[0].chatMode).toBe('discuss');
  });
});
