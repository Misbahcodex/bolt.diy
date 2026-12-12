import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatImpl } from '~/components/chat/Chat.client';
import { chatId } from '~/lib/persistence/useChatHistory';
import type { FileMap } from '~/lib/stores/files';
import { resetProjectStartupState } from '~/lib/stores/projectStartup';
import { workbenchStore } from '~/lib/stores/workbench';
import type { ActionAlert } from '~/types/actions';
import { buildStaticServerCommand } from '~/utils/staticServer';

const {
  mockCallProjectTool,
  mockGetProjectProcessSnapshot,
  mockReaddir,
  mockPreviewsAtom,
  mockFilesAtom,
  mockAlertAtom,
  mockSupabaseAlertAtom,
  mockDeployAlertAtom,
  mockArtifactsAtom,
  mockShowWorkbenchAtom,
  mockCurrentViewAtom,
  mockUserSelectedViewAtom,
  mockProjectGenerationAtom,
  mockBoltTerminalExecutionAtom,
  mockBoltHasRunningDevServer,
  mockRefreshAllPreviews,
  mockAutoSelectTemplate,
} = vi.hoisted(() => {
  const createTestAtom = <T,>(initial: T) => {
    let value = initial;

    const listeners = new Set<(v: T) => void>();

    return {
      get: () => value,
      set: (next: T) => {
        value = next;

        for (const listener of listeners) {
          listener(value);
        }
      },
      listen: (listener: (v: T) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      subscribe: (listener: (v: T) => void) => {
        listener(value);
        listeners.add(listener);

        return () => listeners.delete(listener);
      },
      lc: 0,
      off: () => undefined,
    };
  };

  return {
    mockCallProjectTool: vi.fn(),
    mockGetProjectProcessSnapshot: vi.fn<
      () => {
        hasRunningInstall: boolean;
        hasRunningDevServer: boolean;
        hasRunningStaticServer?: boolean;
        lastInstalledPackageJson?: string;
      }
    >(() => ({
      hasRunningInstall: false,
      hasRunningDevServer: false,
      hasRunningStaticServer: false,
      lastInstalledPackageJson: undefined,
    })),
    mockReaddir: vi.fn<() => Promise<string[]>>(),
    mockPreviewsAtom: createTestAtom<Array<{ port: number; ready: boolean; baseUrl: string }>>([]),
    mockFilesAtom: createTestAtom<FileMap>({}),
    mockAlertAtom: createTestAtom<ActionAlert | undefined>(undefined),
    mockSupabaseAlertAtom: createTestAtom<undefined>(undefined),
    mockDeployAlertAtom: createTestAtom<undefined>(undefined),
    mockArtifactsAtom: createTestAtom<Record<string, unknown>>({}),
    mockShowWorkbenchAtom: createTestAtom<boolean>(true),
    mockCurrentViewAtom: createTestAtom<string>('code'),
    mockUserSelectedViewAtom: createTestAtom<string | undefined>(undefined),
    mockProjectGenerationAtom: createTestAtom<number>(1),
    mockBoltTerminalExecutionAtom: createTestAtom<{ sessionId: string; active: boolean } | undefined>(undefined),
    mockBoltHasRunningDevServer: vi.fn(() => false),
    mockRefreshAllPreviews: vi.fn(),
    mockAutoSelectTemplate: { value: false },
  };
});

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
    autoSelectTemplate: mockAutoSelectTemplate.value,
    contextOptimizationEnabled: false,
  }),
}));

vi.mock('~/lib/webcontainer', () => ({
  webcontainer: Promise.resolve({
    workdir: '/home/project',
    fs: {
      readdir: mockReaddir,
    },
  }),
}));

vi.mock('~/lib/stores/workbench', () => ({
  workbenchStore: {
    projectGeneration: mockProjectGenerationAtom,
    previews: mockPreviewsAtom,
    files: mockFilesAtom,
    alert: mockAlertAtom,
    actionAlert: mockAlertAtom,
    supabaseAlert: mockSupabaseAlertAtom,
    deployAlert: mockDeployAlertAtom,
    artifacts: mockArtifactsAtom,
    showWorkbench: mockShowWorkbenchAtom,
    currentView: mockCurrentViewAtom,
    userSelectedView: mockUserSelectedViewAtom,
    selectWorkbenchView: vi.fn((view: string, opts?: { userInitiated?: boolean }) => {
      if (opts?.userInitiated) {
        mockUserSelectedViewAtom.set(view);
      }

      mockCurrentViewAtom.set(view);
    }),
    clearUserSelectedView: vi.fn(() => mockUserSelectedViewAtom.set(undefined)),
    boltTerminal: {
      executionState: mockBoltTerminalExecutionAtom,
      hasRunningDevServer: mockBoltHasRunningDevServer,
      stop: vi.fn(),
    },
    waitForExecutionQueue: async () => undefined,
    waitForFileActions: async () => undefined,
    setReloadedMessages: vi.fn(),
    clearAlert: () => mockAlertAtom.set(undefined),
    clearSupabaseAlert: vi.fn(),
    clearDeployAlert: vi.fn(),
    abortAllActions: vi.fn(),
    getModifiedFiles: () => undefined,
    resetAllFileModifications: vi.fn(),
    addArtifact: vi.fn(),
    updateArtifact: vi.fn(),
    addAction: vi.fn(),
    runAction: vi.fn(),
  },
}));

vi.mock('~/lib/runtime/projectMcp', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~/lib/runtime/projectMcp')>();

  return {
    ...actual,
    callProjectMcpTool: mockCallProjectTool,
    getProjectProcessSnapshot: mockGetProjectProcessSnapshot,
  };
});

vi.mock('~/lib/stores/previews', () => ({
  usePreviewStore: () => ({
    refreshAllPreviews: mockRefreshAllPreviews,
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

const PACKAGE_JSON = JSON.stringify({
  name: 'demo-app',
  scripts: { dev: 'vite' },
});

function sseResponse(events: Array<Record<string, unknown>>) {
  const body = `${events.map((event) => `data: ${JSON.stringify(event)}`).join('\n\n')}\n\n`;

  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
  });
}

function renderChat() {
  return render(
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
}

function submitPrompt(prompt: string) {
  fireEvent.change(screen.getByPlaceholderText('Build a web app that...'), {
    target: { value: prompt },
  });
  fireEvent.click(screen.getByTitle('Run prompt'));
}

describe('Post-turn project bootstrap in Chat.client.tsx', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class ResizeObserver {
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = vi.fn();
      };
    }

    mockAutoSelectTemplate.value = false;
    chatId.set(undefined);
    resetProjectStartupState(mockProjectGenerationAtom.get());
    mockFilesAtom.set({});
    mockPreviewsAtom.set([]);
    mockAlertAtom.set(undefined);
    mockArtifactsAtom.set({});
    mockCurrentViewAtom.set('code');
    mockUserSelectedViewAtom.set(undefined);
    mockBoltTerminalExecutionAtom.set(undefined);
    mockBoltHasRunningDevServer.mockReset();
    mockBoltHasRunningDevServer.mockReturnValue(false);
    mockRefreshAllPreviews.mockReset();
    mockReaddir.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
    mockGetProjectProcessSnapshot.mockReturnValue({
      hasRunningInstall: false,
      hasRunningDevServer: false,
      lastInstalledPackageJson: undefined,
    });

    mockCallProjectTool.mockReset();
    mockCallProjectTool.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name === 'project_write_file') {
        const filePath = String(args.path ?? '');
        const absPath = filePath.startsWith('/home/project/') ? filePath : `/home/project/${filePath}`;
        mockFilesAtom.set({
          ...mockFilesAtom.get(),
          [absPath]: { type: 'file', content: String(args.content ?? ''), isBinary: false },
        });

        return { structuredContent: { written: true, path: filePath } };
      }

      if (name === 'project_run_command') {
        const purpose = String(args.purpose ?? 'other');

        if (purpose === 'install') {
          return {
            structuredContent: {
              processId: 'p-install-1',
              command: args.command,
              purpose,
              status: 'exited',
              exitCode: 0,
              output: 'added 10 packages',
            },
          };
        }

        if (purpose === 'run') {
          return {
            structuredContent: {
              processId: 'p-dev-1',
              command: args.command,
              purpose,
              status: 'running',
              output: 'VITE ready',
            },
          };
        }
      }

      return { structuredContent: {} };
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('runs install + dev once when agent writes files and stops without running commands, and does NOT run mid-turn while continuation is pending', async () => {
    let chatPostCount = 0;

    const installGate = Promise.withResolvers<void>();
    const devGate = Promise.withResolvers<void>();

    const defaultImpl = mockCallProjectTool.getMockImplementation()!;
    mockCallProjectTool.mockImplementation(async (name: string, args: Record<string, unknown>, ...rest: unknown[]) => {
      if (name === 'project_run_command' && args.purpose === 'install') {
        await installGate.promise;
      }

      if (name === 'project_run_command' && args.purpose === 'run') {
        await devGate.promise;
      }

      return defaultImpl(name, args, ...rest);
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('/api/chat') && init?.method?.toUpperCase() === 'POST') {
        chatPostCount += 1;

        if (chatPostCount === 1) {
          // Stream segment 1: agent writes files (onFinish fires here BEFORE continuation finishes)
          return sseResponse([
            { type: 'start', messageId: 'msg-t1' },
            { type: 'data-turn', data: { turnId: 'turn-1', status: 'active' }, transient: true },
            { type: 'start-step' },
            {
              type: 'tool-input-available',
              toolCallId: 'tc_pkg',
              toolName: 'project_write_file',
              input: { path: 'package.json', content: PACKAGE_JSON },
            },
            {
              type: 'tool-input-available',
              toolCallId: 'tc_app',
              toolName: 'project_write_file',
              input: { path: 'src/App.tsx', content: 'export default function App() { return null; }' },
            },
            { type: 'finish-step' },
            { type: 'finish' },
          ]);
        }

        // Stream segment 2 (continuation): model stops after summarizing, without running install or dev
        expect(mockCallProjectTool.mock.calls.filter(([name]) => name === 'project_run_command')).toHaveLength(0);

        return sseResponse([
          { type: 'start', messageId: 'msg-t1' },
          { type: 'start-step' },
          { type: 'text-start', id: 'txt-1' },
          { type: 'text-delta', id: 'txt-1', delta: 'Wrote package.json and src/App.tsx.' },
          { type: 'text-end', id: 'txt-1' },
          { type: 'finish-step' },
          { type: 'finish' },
        ]);
      }

      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    renderChat();
    submitPrompt('Build a React app');

    await waitFor(() => expect(chatPostCount).toBe(2), { timeout: 5000 });

    expect(await screen.findByText('Installing dependencies...')).toBeInTheDocument();
    installGate.resolve();

    expect(await screen.findByText('Starting preview...')).toBeInTheDocument();
    devGate.resolve();

    await waitFor(() => {
      const runCalls = mockCallProjectTool.mock.calls.filter(([name]) => name === 'project_run_command');
      expect(runCalls).toHaveLength(2);
      expect(runCalls[0][1]).toMatchObject({ command: 'npm install --no-audit --no-fund', purpose: 'install' });
      expect(runCalls[1][1]).toMatchObject({ command: 'npm run dev', purpose: 'run' });
    });
  });

  it('does not run install or dev when the agent already started a dev server', async () => {
    let chatPostCount = 0;

    let processState = {
      hasRunningInstall: false,
      hasRunningDevServer: false,
      lastInstalledPackageJson: undefined as string | undefined,
    };

    mockGetProjectProcessSnapshot.mockImplementation(() => processState);
    mockReaddir.mockResolvedValue(['.vite']);

    mockCallProjectTool.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name === 'project_write_file') {
        const filePath = String(args.path ?? '');
        mockFilesAtom.set({
          ...mockFilesAtom.get(),
          [`/home/project/${filePath}`]: { type: 'file', content: String(args.content ?? ''), isBinary: false },
        });

        return { structuredContent: { written: true, path: filePath } };
      }

      if (name === 'project_run_command' && args.purpose === 'run') {
        processState = { ...processState, hasRunningDevServer: true };
        return {
          structuredContent: { processId: 'p-agent-dev', command: args.command, purpose: 'run', status: 'running' },
        };
      }

      return { structuredContent: {} };
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('/api/chat') && init?.method?.toUpperCase() === 'POST') {
        chatPostCount += 1;

        if (chatPostCount === 1) {
          return sseResponse([
            { type: 'start', messageId: 'msg-t2' },
            { type: 'data-turn', data: { turnId: 'turn-dev', status: 'active' }, transient: true },
            { type: 'start-step' },
            {
              type: 'tool-input-available',
              toolCallId: 'tc_pkg',
              toolName: 'project_write_file',
              input: { path: 'package.json', content: PACKAGE_JSON },
            },
            {
              type: 'tool-input-available',
              toolCallId: 'tc_dev',
              toolName: 'project_run_command',
              input: { command: 'npm run dev', purpose: 'run' },
            },
            { type: 'finish-step' },
            { type: 'finish' },
          ]);
        }

        return sseResponse([
          { type: 'start', messageId: 'msg-t2' },
          { type: 'start-step' },
          { type: 'text-start', id: 'txt-1' },
          { type: 'text-delta', id: 'txt-1', delta: 'Dev server is running.' },
          { type: 'text-end', id: 'txt-1' },
          { type: 'finish-step' },
          { type: 'finish' },
        ]);
      }

      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    renderChat();
    submitPrompt('Start dev server');

    await waitFor(() => expect(chatPostCount).toBe(2), { timeout: 5000 });
    await screen.findByText('Dev server is running.');
    await new Promise((resolve) => setTimeout(resolve, 100));

    // Only the single agent tool call ran — no duplicate bootstrap call.
    const runCalls = mockCallProjectTool.mock.calls.filter(([name]) => name === 'project_run_command');
    expect(runCalls).toHaveLength(1);
    expect(runCalls[0][1]).toMatchObject({ purpose: 'run' });
  });

  it('does not start a duplicate install when the agent is currently running npm install', async () => {
    let chatPostCount = 0;

    mockFilesAtom.set({
      '/home/project/package.json': { type: 'file', content: PACKAGE_JSON, isBinary: false },
    });
    mockGetProjectProcessSnapshot.mockReturnValue({
      hasRunningInstall: true,
      hasRunningDevServer: false,
      lastInstalledPackageJson: undefined,
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('/api/chat') && init?.method?.toUpperCase() === 'POST') {
        chatPostCount += 1;
        return sseResponse([
          { type: 'start', messageId: 'msg-t3' },
          { type: 'start-step' },
          { type: 'text-start', id: 'txt-1' },
          { type: 'text-delta', id: 'txt-1', delta: 'Install started in background.' },
          { type: 'text-end', id: 'txt-1' },
          { type: 'finish-step' },
          { type: 'finish' },
        ]);
      }

      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    renderChat();
    submitPrompt('Install packages');

    await waitFor(() => expect(chatPostCount).toBe(1), { timeout: 5000 });
    await screen.findByText('Install started in background.');
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(mockCallProjectTool.mock.calls.filter(([name]) => name === 'project_run_command')).toHaveLength(0);
  });

  it('runs dev only when node_modules exists and package.json is unchanged', async () => {
    let chatPostCount = 0;

    mockFilesAtom.set({
      '/home/project/package.json': { type: 'file', content: PACKAGE_JSON, isBinary: false },
      '/home/project/src/App.tsx': { type: 'file', content: 'export default () => "v1";', isBinary: false },
    });
    mockReaddir.mockResolvedValue(['react']);
    mockGetProjectProcessSnapshot.mockReturnValue({
      hasRunningInstall: false,
      hasRunningDevServer: false,
      lastInstalledPackageJson: PACKAGE_JSON,
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('/api/chat') && init?.method?.toUpperCase() === 'POST') {
        chatPostCount += 1;

        if (chatPostCount === 1) {
          return sseResponse([
            { type: 'start', messageId: 'msg-t4' },
            { type: 'data-turn', data: { turnId: 'turn-devonly', status: 'active' }, transient: true },
            { type: 'start-step' },
            {
              type: 'tool-input-available',
              toolCallId: 'tc_app',
              toolName: 'project_write_file',
              input: { path: 'src/App.tsx', content: 'export default () => "v2";' },
            },
            { type: 'finish-step' },
            { type: 'finish' },
          ]);
        }

        return sseResponse([
          { type: 'start', messageId: 'msg-t4' },
          { type: 'start-step' },
          { type: 'text-start', id: 'txt-1' },
          { type: 'text-delta', id: 'txt-1', delta: 'Updated App.tsx.' },
          { type: 'text-end', id: 'txt-1' },
          { type: 'finish-step' },
          { type: 'finish' },
        ]);
      }

      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    renderChat();
    submitPrompt('Update heading');

    await waitFor(() => expect(chatPostCount).toBe(2), { timeout: 5000 });

    await waitFor(() => {
      const runCalls = mockCallProjectTool.mock.calls.filter(([name]) => name === 'project_run_command');
      expect(runCalls).toHaveLength(1);
      expect(runCalls[0][1]).toMatchObject({ command: 'npm run dev', purpose: 'run' });
    });
  });

  it('does nothing when the turn ends with budget_exceeded or an error', async () => {
    mockFilesAtom.set({
      '/home/project/package.json': { type: 'file', content: PACKAGE_JSON, isBinary: false },
    });

    let chatPostCount = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('/api/chat') && init?.method?.toUpperCase() === 'POST') {
        chatPostCount += 1;

        if (chatPostCount === 1) {
          return sseResponse([
            { type: 'start', messageId: 'msg-budget' },
            { type: 'data-turn', data: { turnId: 'turn-b', status: 'budget_exceeded' }, transient: true },
            { type: 'start-step' },
            { type: 'text-start', id: 'txt-b' },
            { type: 'text-delta', id: 'txt-b', delta: 'Token budget reached.' },
            { type: 'text-end', id: 'txt-b' },
            { type: 'finish-step' },
            { type: 'finish' },
          ]);
        }

        return new Response(JSON.stringify({ error: 'Server failed' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    renderChat();

    submitPrompt('First run');
    await waitFor(() => expect(chatPostCount).toBe(1), { timeout: 5000 });
    await screen.findByText('Token budget reached.');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(mockCallProjectTool.mock.calls.filter(([name]) => name === 'project_run_command')).toHaveLength(0);

    const composer = await screen.findByPlaceholderText('What would you like to build with ORIX?');
    fireEvent.change(composer, { target: { value: 'Second run' } });
    fireEvent.keyDown(composer, { key: 'Enter', shiftKey: false });
    await waitFor(() => expect(chatPostCount).toBe(2), { timeout: 5000 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(mockCallProjectTool.mock.calls.filter(([name]) => name === 'project_run_command')).toHaveLength(0);
  });

  it('starts an inline static preview server for a plain HTML site with root index.html and no package.json', async () => {
    let chatPostCount = 0;

    const staticGate = Promise.withResolvers<void>();

    const defaultImpl = mockCallProjectTool.getMockImplementation()!;
    mockCallProjectTool.mockImplementation(async (name: string, args: Record<string, unknown>, ...rest: unknown[]) => {
      if (name === 'project_run_command' && args.purpose === 'run') {
        await staticGate.promise;
      }

      return defaultImpl(name, args, ...rest);
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('/api/chat') && init?.method?.toUpperCase() === 'POST') {
        chatPostCount += 1;

        if (chatPostCount === 1) {
          return sseResponse([
            { type: 'start', messageId: 'msg-html' },
            { type: 'data-turn', data: { turnId: 'turn-html', status: 'active' }, transient: true },
            { type: 'start-step' },
            {
              type: 'tool-input-available',
              toolCallId: 'tc_html',
              toolName: 'project_write_file',
              input: { path: 'index.html', content: '<!doctype html><html><body><h1>Hi</h1></body></html>' },
            },
            { type: 'finish-step' },
            { type: 'finish' },
          ]);
        }

        return sseResponse([
          { type: 'start', messageId: 'msg-html' },
          { type: 'start-step' },
          { type: 'text-start', id: 'txt-h' },
          { type: 'text-delta', id: 'txt-h', delta: 'Created index.html.' },
          { type: 'text-end', id: 'txt-h' },
          { type: 'finish-step' },
          { type: 'finish' },
        ]);
      }

      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    renderChat();
    submitPrompt('Make a static HTML page');

    await waitFor(() => expect(chatPostCount).toBe(2), { timeout: 5000 });
    expect(await screen.findByText('Starting preview...')).toBeInTheDocument();
    staticGate.resolve();

    await waitFor(() => {
      const runCalls = mockCallProjectTool.mock.calls.filter(([name]) => name === 'project_run_command');
      expect(runCalls).toHaveLength(1);
      expect(runCalls[0][1]).toMatchObject({
        purpose: 'run',
        command: expect.stringMatching(/^node -e /),
      });
    });

    // No helper server file is added to the user project files
    expect(Object.keys(mockFilesAtom.get())).toEqual(['/home/project/index.html']);
  });

  it('does nothing when neither package.json nor root index.html exists', async () => {
    let chatPostCount = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('/api/chat') && init?.method?.toUpperCase() === 'POST') {
        chatPostCount += 1;

        if (chatPostCount === 1) {
          return sseResponse([
            { type: 'start', messageId: 'msg-readme' },
            { type: 'data-turn', data: { turnId: 'turn-readme', status: 'active' }, transient: true },
            { type: 'start-step' },
            {
              type: 'tool-input-available',
              toolCallId: 'tc_readme',
              toolName: 'project_write_file',
              input: { path: 'README.md', content: '# Notes' },
            },
            { type: 'finish-step' },
            { type: 'finish' },
          ]);
        }

        return sseResponse([
          { type: 'start', messageId: 'msg-readme' },
          { type: 'start-step' },
          { type: 'text-start', id: 'txt-r' },
          { type: 'text-delta', id: 'txt-r', delta: 'Wrote README.md.' },
          { type: 'text-end', id: 'txt-r' },
          { type: 'finish-step' },
          { type: 'finish' },
        ]);
      }

      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    renderChat();
    submitPrompt('Create notes markdown');

    await waitFor(() => expect(chatPostCount).toBe(2), { timeout: 5000 });
    await screen.findByText('Wrote README.md.');
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(mockCallProjectTool.mock.calls.filter(([name]) => name === 'project_run_command')).toHaveLength(0);
  });

  it('stops the static server and runs install + dev when package.json is later added', async () => {
    let chatPostCount = 0;

    mockFilesAtom.set({
      '/home/project/index.html': { type: 'file', content: '<!doctype html><html></html>', isBinary: false },
    });
    mockPreviewsAtom.set([{ port: 3000, ready: true, baseUrl: 'http://localhost:3000' }]);

    let processState = {
      hasRunningInstall: false,
      hasRunningDevServer: false,
      hasRunningStaticServer: true,
      runningStaticProcessIds: ['p-static-1'],
      lastInstalledPackageJson: undefined as string | undefined,
    };
    mockGetProjectProcessSnapshot.mockImplementation(() => processState);

    const defaultImpl = mockCallProjectTool.getMockImplementation()!;
    mockCallProjectTool.mockImplementation(async (name: string, args: Record<string, unknown>, ...rest: unknown[]) => {
      if (name === 'project_stop_process' && args.processId === 'p-static-1') {
        processState = { ...processState, hasRunningStaticServer: false, runningStaticProcessIds: [] };
        mockPreviewsAtom.set([]);

        return { structuredContent: { processId: 'p-static-1', stopped: true } };
      }

      return defaultImpl(name, args, ...rest);
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('/api/chat') && init?.method?.toUpperCase() === 'POST') {
        chatPostCount += 1;

        if (chatPostCount === 1) {
          return sseResponse([
            { type: 'start', messageId: 'msg-upgrade-vite' },
            { type: 'data-turn', data: { turnId: 'turn-up', status: 'active' }, transient: true },
            { type: 'start-step' },
            {
              type: 'tool-input-available',
              toolCallId: 'tc_pkg_add',
              toolName: 'project_write_file',
              input: { path: 'package.json', content: PACKAGE_JSON },
            },
            { type: 'finish-step' },
            { type: 'finish' },
          ]);
        }

        return sseResponse([
          { type: 'start', messageId: 'msg-upgrade-vite' },
          { type: 'start-step' },
          { type: 'text-start', id: 'txt-u' },
          { type: 'text-delta', id: 'txt-u', delta: 'Added package.json.' },
          { type: 'text-end', id: 'txt-u' },
          { type: 'finish-step' },
          { type: 'finish' },
        ]);
      }

      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    renderChat();
    submitPrompt('Upgrade to Vite');

    await waitFor(() => expect(chatPostCount).toBe(2), { timeout: 5000 });

    await waitFor(() => {
      const stopCalls = mockCallProjectTool.mock.calls.filter(([name]) => name === 'project_stop_process');
      expect(stopCalls).toHaveLength(1);
      expect(stopCalls[0][1]).toEqual({ processId: 'p-static-1' });

      const runCalls = mockCallProjectTool.mock.calls.filter(([name]) => name === 'project_run_command');
      expect(runCalls).toHaveLength(2);
      expect(runCalls[0][1]).toMatchObject({ command: 'npm install --no-audit --no-fund', purpose: 'install' });
      expect(runCalls[1][1]).toMatchObject({ command: 'npm run dev', purpose: 'run' });
    });
  });

  it('shows a clear error message if starting the static preview server fails', async () => {
    let chatPostCount = 0;

    mockFilesAtom.set({
      '/home/project/index.html': { type: 'file', content: '<!doctype html><html></html>', isBinary: false },
    });

    mockCallProjectTool.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name === 'project_run_command') {
        return {
          isError: true,
          structuredContent: {
            processId: 'p-static-fail',
            command: args.command,
            purpose: 'run',
            status: 'exited',
            exitCode: 1,
            isError: true,
            error: 'Command exited with code 1.',
            output: 'Error: listen EADDRINUSE: address already in use 0.0.0.0:3000',
          },
        };
      }

      return { structuredContent: {} };
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('/api/chat') && init?.method?.toUpperCase() === 'POST') {
        chatPostCount += 1;

        return sseResponse([
          { type: 'start', messageId: 'msg-static-fail' },
          { type: 'start-step' },
          { type: 'text-start', id: 'txt-sf' },
          { type: 'text-delta', id: 'txt-sf', delta: 'Ready to preview.' },
          { type: 'text-end', id: 'txt-sf' },
          { type: 'finish-step' },
          { type: 'finish' },
        ]);
      }

      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    renderChat();
    submitPrompt('Preview site');

    await waitFor(() => expect(chatPostCount).toBe(1), { timeout: 5000 });

    await waitFor(() => {
      expect(screen.getByText(/EADDRINUSE: address already in use 0\.0\.0\.0:3000/)).toBeInTheDocument();
    });
  });

  it('shows a clear error message with the last lines of output when install fails and does not start dev', async () => {
    let chatPostCount = 0;

    mockFilesAtom.set({
      '/home/project/package.json': { type: 'file', content: PACKAGE_JSON, isBinary: false },
    });

    mockCallProjectTool.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name === 'project_run_command' && args.purpose === 'install') {
        return {
          isError: true,
          structuredContent: {
            processId: 'p-install-fail',
            command: args.command,
            purpose: 'install',
            status: 'exited',
            exitCode: 1,
            isError: true,
            error: 'Command exited with code 1.',
            output:
              'resolving packages...\nnpm ERR! 404 Not Found - GET https://registry.npmjs.org/bad-pkg\nnpm ERR! bad-pkg@1.0.0 is not in this registry.',
          },
        };
      }

      return { structuredContent: {} };
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('/api/chat') && init?.method?.toUpperCase() === 'POST') {
        chatPostCount += 1;

        return sseResponse([
          { type: 'start', messageId: 'msg-fail' },
          { type: 'start-step' },
          { type: 'text-start', id: 'txt-f' },
          { type: 'text-delta', id: 'txt-f', delta: 'Ready to install.' },
          { type: 'text-end', id: 'txt-f' },
          { type: 'finish-step' },
          { type: 'finish' },
        ]);
      }

      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    renderChat();
    submitPrompt('Install dependencies');

    await waitFor(() => expect(chatPostCount).toBe(1), { timeout: 5000 });

    // Only install ran; dev server must NOT start after failed install
    await waitFor(() => {
      const runCalls = mockCallProjectTool.mock.calls.filter(([name]) => name === 'project_run_command');
      expect(runCalls).toHaveLength(1);
      expect(runCalls[0][1]).toMatchObject({ purpose: 'install' });
    });

    // User sees the error alert with the last lines of install output
    await waitFor(() => {
      const alertText = screen.getByText(/bad-pkg@1\.0\.0 is not in this registry/);
      expect(alertText).toBeInTheDocument();
    });
  });

  it('shows the server error visibly and stops without falling back to /api/chat when starter template loading fails', async () => {
    mockAutoSelectTemplate.value = true;

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('/api/github-template')) {
        return new Response(
          JSON.stringify({
            error: 'GitHub template download failed (HTTP 502): rate limit exceeded.',
          }),
          { status: 502, headers: { 'Content-Type': 'application/json' } },
        );
      }

      throw new Error(`Unexpected fetch: ${url}`);
    });

    globalThis.fetch = fetchMock;

    renderChat();
    submitPrompt('Build a React dashboard');

    await waitFor(() => {
      expect(
        screen.getByText(/GitHub template download failed \(HTTP 502\): rate limit exceeded\./),
      ).toBeInTheDocument();
    });

    const chatPosts = fetchMock.mock.calls.filter(([input]) => String(input).includes('/api/chat'));
    expect(chatPosts).toHaveLength(0);
  });

  it('resets userSelectedView on a new user prompt but preserves it across automatic continuations', async () => {
    mockFilesAtom.set({
      '/home/project/package.json': { type: 'file', content: PACKAGE_JSON, isBinary: false },
    });
    mockReaddir.mockResolvedValue(['vite']);
    mockPreviewsAtom.set([{ port: 5173, ready: true, baseUrl: 'https://preview.local' }]);

    let chatPostCount = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('/api/chat') && init?.method?.toUpperCase() === 'POST') {
        chatPostCount += 1;

        if (chatPostCount === 1) {
          // User clicks Code during turn 1 before tool continuation fires
          mockUserSelectedViewAtom.set('code');
          return sseResponse([
            { type: 'start', messageId: 'msg-v1' },
            { type: 'start-step' },
            {
              type: 'tool-input-start',
              toolCallId: 'call-w1',
              toolName: 'project_write_file',
            },
            {
              type: 'tool-input-available',
              toolCallId: 'call-w1',
              toolName: 'project_write_file',
              input: { path: 'src/App.tsx', content: 'export default function App() { return null; }\n' },
            },
            { type: 'finish-step' },
            { type: 'finish' },
          ]);
        }

        if (chatPostCount === 2) {
          // Automatic continuation runs: userSelectedView must STILL be 'code'!
          expect(mockUserSelectedViewAtom.get()).toBe('code');
          return sseResponse([
            { type: 'start', messageId: 'msg-v1' },
            { type: 'start-step' },
            { type: 'text-start', id: 'txt-v2' },
            { type: 'text-delta', id: 'txt-v2', delta: 'Updated component.' },
            { type: 'text-end', id: 'txt-v2' },
            { type: 'finish-step' },
            { type: 'finish' },
          ]);
        }

        // Turn 2 (new user prompt): userSelectedView must have been cleared!
        expect(mockUserSelectedViewAtom.get()).toBeUndefined();

        return sseResponse([
          { type: 'start', messageId: 'msg-v3' },
          { type: 'start-step' },
          { type: 'text-start', id: 'txt-v3' },
          { type: 'text-delta', id: 'txt-v3', delta: 'Second prompt done.' },
          { type: 'text-end', id: 'txt-v3' },
          { type: 'finish-step' },
          { type: 'finish' },
        ]);
      }

      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    renderChat();
    submitPrompt('First turn');
    await waitFor(() => expect(chatPostCount).toBe(2), { timeout: 5000 });
    await screen.findByText('Updated component.');
    expect(mockUserSelectedViewAtom.get()).toBe('code');

    const composer = await screen.findByPlaceholderText('What would you like to build with ORIX?');
    fireEvent.change(composer, { target: { value: 'Second user prompt' } });
    fireEvent.keyDown(composer, { key: 'Enter', shiftKey: false });
    await waitFor(() => expect(chatPostCount).toBe(3), { timeout: 5000 });
    await screen.findByText('Second prompt done.');
    expect(mockUserSelectedViewAtom.get()).toBeUndefined();
  });

  it('runs dev-only bootstrap after a dependency-changing command stopped the dev server when node_modules exists', async () => {
    mockFilesAtom.set({
      '/home/project/package.json': { type: 'file', content: PACKAGE_JSON, isBinary: false },
    });
    mockReaddir.mockResolvedValue(['vite']);
    mockBoltHasRunningDevServer.mockReturnValue(false);

    let chatPostCount = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('/api/chat') && init?.method?.toUpperCase() === 'POST') {
        chatPostCount += 1;
        return sseResponse([
          { type: 'start', messageId: 'msg-dev-restart' },
          { type: 'start-step' },
          { type: 'text-start', id: 'txt-r' },
          { type: 'text-delta', id: 'txt-r', delta: 'Installed package.' },
          { type: 'text-end', id: 'txt-r' },
          { type: 'finish-step' },
          { type: 'finish' },
        ]);
      }

      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    renderChat();
    submitPrompt('Finish after install');
    await waitFor(() => expect(chatPostCount).toBe(1), { timeout: 5000 });

    await waitFor(() => {
      const runCalls = mockCallProjectTool.mock.calls.filter(([name]) => name === 'project_run_command');
      expect(runCalls).toHaveLength(1);
      expect(runCalls[0][1]).toMatchObject({ command: 'npm run dev', purpose: 'run' });
    });
  });

  it('reloads static preview once after an 800ms debounce on a batch of file writes, and does not reload Vite previews', async () => {
    // 1) Static server project: no package.json, active static server process + ready preview on port 3000
    mockFilesAtom.set({
      '/home/project/index.html': { type: 'file', content: '<h1>Old</h1>', isBinary: false },
    });
    mockPreviewsAtom.set([{ port: 3000, ready: true, baseUrl: 'http://localhost:3000' }]);
    mockGetProjectProcessSnapshot.mockReturnValue({
      hasRunningInstall: false,
      hasRunningDevServer: false,
      hasRunningStaticServer: true,
    });

    let chatPostCount = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('/api/chat') && init?.method?.toUpperCase() === 'POST') {
        chatPostCount += 1;

        if (chatPostCount === 1) {
          return sseResponse([
            { type: 'start', messageId: 'msg-static-batch' },
            { type: 'start-step' },
            { type: 'tool-input-start', toolCallId: 'w1', toolName: 'project_write_file' },
            {
              type: 'tool-input-available',
              toolCallId: 'w1',
              toolName: 'project_write_file',
              input: { path: 'index.html', content: '<h1>1</h1>' },
            },
            { type: 'tool-input-start', toolCallId: 'w2', toolName: 'project_write_file' },
            {
              type: 'tool-input-available',
              toolCallId: 'w2',
              toolName: 'project_write_file',
              input: { path: 'style.css', content: 'body { color: red; }' },
            },
            { type: 'tool-input-start', toolCallId: 'w3', toolName: 'project_write_file' },
            {
              type: 'tool-input-available',
              toolCallId: 'w3',
              toolName: 'project_write_file',
              input: { path: 'app.js', content: 'console.log(1);' },
            },
            { type: 'finish-step' },
            { type: 'finish' },
          ]);
        }

        if (chatPostCount === 2) {
          return sseResponse([
            { type: 'start', messageId: 'msg-static-batch' },
            { type: 'start-step' },
            { type: 'text-start', id: 'txt-s' },
            { type: 'text-delta', id: 'txt-s', delta: 'Updated static site.' },
            { type: 'text-end', id: 'txt-s' },
            { type: 'finish-step' },
            { type: 'finish' },
          ]);
        }

        if (chatPostCount === 3) {
          return sseResponse([
            { type: 'start', messageId: 'msg-vite' },
            { type: 'start-step' },
            { type: 'tool-input-start', toolCallId: 'vw1', toolName: 'project_write_file' },
            {
              type: 'tool-input-available',
              toolCallId: 'vw1',
              toolName: 'project_write_file',
              input: { path: 'src/App.tsx', content: 'export default function App() { return <div>Vite</div>; }\n' },
            },
            { type: 'finish-step' },
            { type: 'finish' },
          ]);
        }

        return sseResponse([
          { type: 'start', messageId: 'msg-vite' },
          { type: 'start-step' },
          { type: 'text-start', id: 'txt-v' },
          { type: 'text-delta', id: 'txt-v', delta: 'Updated Vite app.' },
          { type: 'text-end', id: 'txt-v' },
          { type: 'finish-step' },
          { type: 'finish' },
        ]);
      }

      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    renderChat();
    submitPrompt('Edit static files');
    await waitFor(() => expect(chatPostCount).toBe(2), { timeout: 5000 });
    await screen.findByText('Updated static site.');

    await waitFor(() => expect(mockRefreshAllPreviews).toHaveBeenCalledTimes(1), { timeout: 2000 });

    // 2) Switch to Vite project (package.json + running dev server): edits must NOT call refreshAllPreviews
    mockRefreshAllPreviews.mockClear();
    mockFilesAtom.set({
      '/home/project/package.json': { type: 'file', content: PACKAGE_JSON, isBinary: false },
    });
    mockPreviewsAtom.set([{ port: 5173, ready: true, baseUrl: 'http://localhost:5173' }]);
    mockGetProjectProcessSnapshot.mockReturnValue({
      hasRunningInstall: false,
      hasRunningDevServer: true,
      hasRunningStaticServer: false,
    });

    const composer = await screen.findByPlaceholderText('What would you like to build with ORIX?');
    fireEvent.change(composer, { target: { value: 'Edit Vite files' } });
    fireEvent.keyDown(composer, { key: 'Enter', shiftKey: false });
    await waitFor(() => expect(chatPostCount).toBe(4), { timeout: 5000 });
    await screen.findByText('Updated Vite app.');

    await new Promise((resolve) => setTimeout(resolve, 950));
    expect(mockRefreshAllPreviews).not.toHaveBeenCalled();
  });
});

describe('Reloaded project single-start guard and install failure UX', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class ResizeObserver {
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = vi.fn();
      };
    }

    mockAutoSelectTemplate.value = false;
    chatId.set(undefined);
    resetProjectStartupState(mockProjectGenerationAtom.get());
    mockFilesAtom.set({});
    mockPreviewsAtom.set([]);
    mockAlertAtom.set(undefined);
    mockArtifactsAtom.set({});
    mockCurrentViewAtom.set('code');
    mockUserSelectedViewAtom.set(undefined);
    mockBoltTerminalExecutionAtom.set(undefined);
    mockBoltHasRunningDevServer.mockReset();
    mockBoltHasRunningDevServer.mockReturnValue(false);
    mockRefreshAllPreviews.mockReset();
    mockReaddir.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
    mockGetProjectProcessSnapshot.mockReturnValue({
      hasRunningInstall: false,
      hasRunningDevServer: false,
      hasRunningStaticServer: false,
      lastInstalledPackageJson: undefined,
    });
    mockCallProjectTool.mockReset();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    chatId.set(undefined);
  });

  it('runs install and dev server once on reload with package.json and no node_modules even when bootstrap triggers during restore', async () => {
    chatId.set('chat-reload-pkg');
    mockFilesAtom.set({
      '/home/project/package.json': { type: 'file', content: PACKAGE_JSON, isBinary: false },
    });

    const installStarted = Promise.withResolvers<void>();
    const installGate = Promise.withResolvers<void>();

    mockCallProjectTool.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name === 'project_run_command' && args.purpose === 'install') {
        installStarted.resolve();
        await installGate.promise;

        return {
          structuredContent: {
            processId: 'p-install-reload',
            command: args.command,
            purpose: 'install',
            status: 'exited',
            exitCode: 0,
            output: 'added 10 packages',
          },
        };
      }

      if (name === 'project_run_command' && args.purpose === 'run') {
        return {
          structuredContent: {
            processId: 'p-dev-reload',
            command: args.command,
            purpose: 'run',
            status: 'running',
            output: 'VITE ready',
          },
        };
      }

      return { structuredContent: {} };
    });

    let chatPostCount = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('/api/chat') && init?.method?.toUpperCase() === 'POST') {
        chatPostCount += 1;

        return sseResponse([
          { type: 'start', messageId: 'msg-followup' },
          { type: 'start-step' },
          { type: 'text-start', id: 'txt-f' },
          { type: 'text-delta', id: 'txt-f', delta: 'Follow-up acknowledged.' },
          { type: 'text-end', id: 'txt-f' },
          { type: 'finish-step' },
          { type: 'finish' },
        ]);
      }

      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    render(
      <MemoryRouter>
        <ChatImpl
          initialMessages={[{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Build app' }] } as any]}
          archivedMessages={[]}
          restoredProject={{
            type: 'Node.js',
            setupCommand: 'npm install',
            startCommand: 'npm run dev',
            followupMessage: '',
          }}
          chatChanged={true}
          storeMessageHistory={vi.fn().mockResolvedValue(undefined)}
          importChat={vi.fn().mockResolvedValue(undefined)}
          exportChat={vi.fn()}
        />
      </MemoryRouter>,
    );

    await installStarted.promise;

    // Trigger a turn whose completion activates the post-turn bootstrap effect while restore start is in progress
    const composer = await screen.findByPlaceholderText('What would you like to build with ORIX?');
    fireEvent.change(composer, { target: { value: 'Quick check' } });
    fireEvent.keyDown(composer, { key: 'Enter', shiftKey: false });
    await waitFor(() => expect(chatPostCount).toBe(1), { timeout: 5000 });
    await screen.findByText('Follow-up acknowledged.');
    await new Promise((resolve) => setTimeout(resolve, 60));

    // Only one install must have been started so far; bootstrap must not start a second install
    expect(
      mockCallProjectTool.mock.calls.filter(
        ([name, args]) => name === 'project_run_command' && args.purpose === 'install',
      ),
    ).toHaveLength(1);

    installGate.resolve();

    await waitFor(() => {
      const runCalls = mockCallProjectTool.mock.calls.filter(([name]) => name === 'project_run_command');
      expect(runCalls.filter(([, args]) => args.purpose === 'install')).toHaveLength(1);
      expect(runCalls.filter(([, args]) => args.purpose === 'run')).toHaveLength(1);
    });
  });

  it('starts one static server when reloading a static HTML project even if bootstrap activates concurrently', async () => {
    chatId.set('chat-reload-static');
    mockFilesAtom.set({
      '/home/project/index.html': { type: 'file', content: '<h1>Static Site</h1>', isBinary: false },
    });

    const staticStarted = Promise.withResolvers<void>();
    const staticGate = Promise.withResolvers<void>();

    mockCallProjectTool.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name === 'project_run_command' && args.purpose === 'run') {
        staticStarted.resolve();
        await staticGate.promise;

        return {
          structuredContent: {
            processId: 'p-static-reload',
            command: args.command,
            purpose: 'run',
            status: 'port-ready',
            output: 'Listening on 3000',
          },
        };
      }

      return { structuredContent: {} };
    });

    let chatPostCount = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('/api/chat') && init?.method?.toUpperCase() === 'POST') {
        chatPostCount += 1;

        return sseResponse([
          { type: 'start', messageId: 'msg-static-reload' },
          { type: 'start-step' },
          { type: 'text-start', id: 'txt-sr' },
          { type: 'text-delta', id: 'txt-sr', delta: 'Static note.' },
          { type: 'text-end', id: 'txt-sr' },
          { type: 'finish-step' },
          { type: 'finish' },
        ]);
      }

      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    render(
      <MemoryRouter>
        <ChatImpl
          initialMessages={[{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Build static site' }] } as any]}
          archivedMessages={[]}
          restoredProject={{
            type: 'Static',
            setupCommand: '',
            startCommand: buildStaticServerCommand(3000),
            followupMessage: '',
          }}
          chatChanged={true}
          storeMessageHistory={vi.fn().mockResolvedValue(undefined)}
          importChat={vi.fn().mockResolvedValue(undefined)}
          exportChat={vi.fn()}
        />
      </MemoryRouter>,
    );

    await staticStarted.promise;

    const composer = await screen.findByPlaceholderText('What would you like to build with ORIX?');
    fireEvent.change(composer, { target: { value: 'Confirm static' } });
    fireEvent.keyDown(composer, { key: 'Enter', shiftKey: false });
    await waitFor(() => expect(chatPostCount).toBe(1), { timeout: 5000 });
    await screen.findByText('Static note.');

    staticGate.resolve();
    await new Promise((resolve) => setTimeout(resolve, 60));

    const runCalls = mockCallProjectTool.mock.calls.filter(([name]) => name === 'project_run_command');
    expect(runCalls).toHaveLength(1);
    expect(runCalls[0][1]).toMatchObject({
      purpose: 'run',
      command: expect.stringMatching(/^node -e /),
    });
  });

  it('does not start a second server on reload when a dev server is already running', async () => {
    chatId.set('chat-reload-dev-running');
    mockFilesAtom.set({
      '/home/project/package.json': { type: 'file', content: PACKAGE_JSON, isBinary: false },
    });
    mockGetProjectProcessSnapshot.mockReturnValue({
      hasRunningInstall: false,
      hasRunningDevServer: true,
      hasRunningStaticServer: false,
    });
    mockPreviewsAtom.set([{ port: 5173, ready: true, baseUrl: 'http://localhost:5173' }]);

    render(
      <MemoryRouter>
        <ChatImpl
          initialMessages={[{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Build app' }] } as any]}
          archivedMessages={[]}
          restoredProject={{
            type: 'Node.js',
            setupCommand: 'npm install',
            startCommand: 'npm run dev',
            followupMessage: '',
          }}
          chatChanged={true}
          storeMessageHistory={vi.fn().mockResolvedValue(undefined)}
          importChat={vi.fn().mockResolvedValue(undefined)}
          exportChat={vi.fn()}
        />
      </MemoryRouter>,
    );

    await new Promise((resolve) => setTimeout(resolve, 80));

    expect(mockCallProjectTool.mock.calls.filter(([name]) => name === 'project_run_command')).toHaveLength(0);
    expect(screen.queryByText('Installing dependencies & starting preview...')).not.toBeInTheDocument();
  });

  it('shows formatted actionAlert with output tail and clears progress notice when install fails on reload', async () => {
    chatId.set('chat-reload-install-fail');
    mockFilesAtom.set({
      '/home/project/package.json': { type: 'file', content: PACKAGE_JSON, isBinary: false },
    });

    mockCallProjectTool.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name === 'project_run_command' && args.purpose === 'install') {
        return {
          isError: true,
          structuredContent: {
            processId: 'p-install-fail',
            command: args.command,
            purpose: 'install',
            status: 'exited',
            exitCode: 1,
            output:
              'npm warn deprecated foo@1.0.0\nnpm error code ERESOLVE\nnpm error unable to resolve dependency tree\n',
            error: 'Command exited with code 1.',
          },
        };
      }

      return { structuredContent: {} };
    });

    render(
      <MemoryRouter>
        <ChatImpl
          initialMessages={[{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Build app' }] } as any]}
          archivedMessages={[]}
          restoredProject={{
            type: 'Node.js',
            setupCommand: 'npm install',
            startCommand: 'npm run dev',
            followupMessage: '',
          }}
          chatChanged={true}
          storeMessageHistory={vi.fn().mockResolvedValue(undefined)}
          importChat={vi.fn().mockResolvedValue(undefined)}
          exportChat={vi.fn()}
        />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(mockAlertAtom.get()).toMatchObject({
        type: 'error',
        title: 'Dependency Installation Failed',
        description: expect.stringContaining('unable to resolve dependency tree'),
        content: expect.stringContaining('$ npm install'),
        source: 'terminal',
      });
    });

    await waitFor(() => {
      expect(screen.queryByText('Installing dependencies & starting preview...')).not.toBeInTheDocument();
    });
  });

  it('does not re-execute starter file writes or setup start actions on reload when history contains template markup', async () => {
    chatId.set('chat-reload-template-history');
    mockFilesAtom.set({
      '/home/project/package.json': { type: 'file', content: PACKAGE_JSON, isBinary: false },
      '/home/project/src/App.tsx': {
        type: 'file',
        content: 'export default function App() { return <h1>Saved</h1>; }',
        isBinary: false,
      },
    });

    vi.mocked(workbenchStore.addArtifact).mockClear();
    vi.mocked(workbenchStore.addAction).mockClear();
    vi.mocked(workbenchStore.runAction).mockClear();

    mockCallProjectTool.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name === 'project_run_command' && args.purpose === 'install') {
        return {
          structuredContent: {
            processId: 'p-install-tpl',
            command: args.command,
            purpose: 'install',
            status: 'exited',
            exitCode: 0,
            output: 'added 5 packages',
          },
        };
      }

      if (name === 'project_run_command' && args.purpose === 'run') {
        return {
          structuredContent: {
            processId: 'p-dev-tpl',
            command: args.command,
            purpose: 'run',
            status: 'port-ready',
            output: 'VITE ready on 5173',
          },
        };
      }

      return { structuredContent: {} };
    });

    render(
      <MemoryRouter>
        <ChatImpl
          initialMessages={[
            {
              id: 'm-tpl-files',
              role: 'assistant',
              parts: [
                {
                  type: 'text',
                  text: '<boltArtifact id="imported-files" title="Starter"><boltAction type="file" filePath="src/App.tsx">starter placeholder</boltAction></boltArtifact>',
                },
              ],
            } as any,
            {
              id: 'm-tpl-setup',
              role: 'assistant',
              parts: [
                {
                  type: 'text',
                  text: '<boltArtifact id="project-setup" title="Setup"><boltAction type="shell">npm install</boltAction><boltAction type="start">npm run dev</boltAction></boltArtifact>',
                },
              ],
            } as any,
          ]}
          archivedMessages={[]}
          restoredProject={{
            type: 'Node.js',
            setupCommand: 'npm install',
            startCommand: 'npm run dev',
            followupMessage: '',
          }}
          chatChanged={true}
          storeMessageHistory={vi.fn().mockResolvedValue(undefined)}
          importChat={vi.fn().mockResolvedValue(undefined)}
          exportChat={vi.fn()}
        />
      </MemoryRouter>,
    );

    await waitFor(() => {
      const runCalls = mockCallProjectTool.mock.calls.filter(([name]) => name === 'project_run_command');
      expect(runCalls.filter(([, args]) => args.purpose === 'install')).toHaveLength(1);
      expect(runCalls.filter(([, args]) => args.purpose === 'run')).toHaveLength(1);
    });

    await new Promise((resolve) => setTimeout(resolve, 60));

    // ActionRunner must NOT overwrite snapshot files or start a second dev server via BoltShell
    expect(workbenchStore.runAction).not.toHaveBeenCalled();
    expect(workbenchStore.addAction).not.toHaveBeenCalled();
    expect(mockFilesAtom.get()['/home/project/src/App.tsx']).toMatchObject({
      type: 'file',
      content: 'export default function App() { return <h1>Saved</h1>; }',
    });
  });

  it('still blocks template replay when hasSnapshot is true without restoredProject', async () => {
    chatId.set('chat-reload-snapshot-no-commands');
    mockFilesAtom.set({
      '/home/project/src/App.tsx': {
        type: 'file',
        content: 'export default function App() { return <h1>Snapshot Only</h1>; }',
        isBinary: false,
      },
    });

    vi.mocked(workbenchStore.runAction).mockClear();
    vi.mocked(workbenchStore.addAction).mockClear();

    render(
      <MemoryRouter>
        <ChatImpl
          initialMessages={[
            {
              id: 'm-tpl-files-only',
              role: 'assistant',
              parts: [
                {
                  type: 'text',
                  text: '<boltArtifact id="imported-files" title="Starter"><boltAction type="file" filePath="src/App.tsx">starter placeholder</boltAction></boltArtifact>',
                },
              ],
            } as any,
          ]}
          archivedMessages={[]}
          hasSnapshot={true}
          chatChanged={true}
          storeMessageHistory={vi.fn().mockResolvedValue(undefined)}
          importChat={vi.fn().mockResolvedValue(undefined)}
          exportChat={vi.fn()}
        />
      </MemoryRouter>,
    );

    await new Promise((resolve) => setTimeout(resolve, 60));

    expect(workbenchStore.runAction).not.toHaveBeenCalled();
    expect(workbenchStore.addAction).not.toHaveBeenCalled();
    expect(mockFilesAtom.get()['/home/project/src/App.tsx']).toMatchObject({
      type: 'file',
      content: 'export default function App() { return <h1>Snapshot Only</h1>; }',
    });
  });
});
