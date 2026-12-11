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
    clearAllCookies();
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

  it('skips autoSelectTemplate in Discuss mode (no GitHub template request and no inflated payload)', async () => {
    mockAutoSelectTemplate = true;
    Cookies.set('agentMode', 'false');

    render(<ChatImpl {...createChatProps()} />);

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

  it('shows Discuss inline notice when in Discuss mode, hides it in Agent, and Switch to Agent persists the cookie', () => {
    Cookies.set('agentMode', 'false');
    render(<ChatImpl {...createChatProps()} />);

    expect(
      screen.getByText("Discuss mode answers questions but doesn't write code. Switch to Agent to build."),
    ).toBeDefined();

    const switchButton = screen.getByRole('button', { name: 'Switch to Agent' });
    fireEvent.click(switchButton);

    expect(Cookies.get('agentMode')).toBe('true');
    expect(screen.getByTitle('Toggle Agent / Discuss Mode').textContent).toContain('Agent');
    expect(
      screen.queryByText("Discuss mode answers questions but doesn't write code. Switch to Agent to build."),
    ).toBeNull();
  });
});
