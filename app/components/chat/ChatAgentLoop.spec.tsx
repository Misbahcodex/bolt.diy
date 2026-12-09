import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatImpl } from '~/components/chat/Chat.client';
import { TURN_BUDGET_EXCEEDED_MESSAGE } from '~/lib/.server/billing/turns';
import type { FileMap } from '~/lib/stores/files';
import type { ActionAlert } from '~/types/actions';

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
  mockProjectGenerationAtom,
  mockBoltTerminalExecutionAtom,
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
    mockCallProjectTool: vi.fn<
      (
        name: string,
        args: Record<string, unknown>,
      ) => Promise<{
        isError?: boolean;
        structuredContent?: Record<string, unknown>;
      }>
    >(async () => ({ structuredContent: { status: 'exited', exitCode: 1, error: 'Failed' } })),
    mockGetProjectProcessSnapshot: vi.fn(() => ({
      hasRunningInstall: false,
      hasRunningDevServer: false,
      lastInstalledPackageJson: undefined as string | undefined,
    })),
    mockReaddir: vi.fn<() => Promise<string[]>>(async () => ['node_modules']),
    mockPreviewsAtom: createTestAtom<Array<{ port: number; ready: boolean; baseUrl: string }>>([]),
    mockFilesAtom: createTestAtom<FileMap>({}),
    mockAlertAtom: createTestAtom<ActionAlert | undefined>(undefined),
    mockSupabaseAlertAtom: createTestAtom<undefined>(undefined),
    mockDeployAlertAtom: createTestAtom<undefined>(undefined),
    mockArtifactsAtom: createTestAtom<Record<string, unknown>>({}),
    mockShowWorkbenchAtom: createTestAtom<boolean>(true),
    mockCurrentViewAtom: createTestAtom<string>('code'),
    mockProjectGenerationAtom: createTestAtom<number>(1),
    mockBoltTerminalExecutionAtom: createTestAtom<{ sessionId: string; active: boolean } | undefined>(undefined),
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
    autoSelectTemplate: false,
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
    boltTerminal: {
      executionState: mockBoltTerminalExecutionAtom,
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

function makeSseResponse(lines: string[]) {
  return new Response(`${lines.join('\n\n')}\n\n`, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
  });
}

describe('Agent loop nudges, stop behavior, and unmet-completion notices in Chat.client.tsx', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class ResizeObserver {
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = vi.fn();
      };
    }

    mockFilesAtom.set({
      '/home/project/package.json': {
        type: 'file',
        content: JSON.stringify({ name: 'demo', scripts: { dev: 'vite', build: 'vite build' } }),
        isBinary: false,
      },
      '/home/project/index.html': {
        type: 'file',
        content: '<!doctype html><html><body><div id="root"></div></body></html>',
        isBinary: false,
      },
    });
    mockPreviewsAtom.set([]);
    mockAlertAtom.set(undefined);
    mockCallProjectTool.mockReset();
    mockCallProjectTool.mockResolvedValue({
      structuredContent: { status: 'exited', exitCode: 1, isError: true, output: 'vite: not found' },
    });
    mockGetProjectProcessSnapshot.mockReturnValue({
      hasRunningInstall: false,
      hasRunningDevServer: false,
      lastInstalledPackageJson: undefined,
    });
    mockReaddir.mockResolvedValue(['node_modules']);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('nudges through continuation path with turnId when prose ends unmet, stops at 3 nudges, and shows unmet notice', async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];

    let callCount = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('/api/chat') && init?.method?.toUpperCase() === 'POST') {
        const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
        capturedBodies.push(body);
        callCount += 1;

        if (callCount === 1) {
          return makeSseResponse([
            `data: ${JSON.stringify({ type: 'start', messageId: 'msg-1' })}`,
            `data: ${JSON.stringify({ type: 'data-turn', data: { turnId: 'turn-nudge-1', status: 'active' }, transient: true })}`,
            `data: ${JSON.stringify({ type: 'start-step' })}`,
            `data: ${JSON.stringify({ type: 'tool-input-available', toolCallId: 'plan-1', toolName: 'agent_plan', input: { goal: 'Build', steps: ['Write'], criteria: [{ id: 'c1', description: 'Built' }], requiresPreview: true }, providerExecuted: true })}`,
            `data: ${JSON.stringify({ type: 'tool-output-available', toolCallId: 'plan-1', output: { plan: { goal: 'Build', steps: ['Write'], criteria: [{ id: 'c1', description: 'Built' }], requiresPreview: true } }, providerExecuted: true })}`,
            `data: ${JSON.stringify({ type: 'text-start', id: 'txt-0' })}`,
            `data: ${JSON.stringify({ type: 'text-delta', id: 'txt-0', delta: 'Here is the initial response.' })}`,
            `data: ${JSON.stringify({ type: 'text-end', id: 'txt-0' })}`,
            `data: ${JSON.stringify({ type: 'finish-step' })}`,
            `data: ${JSON.stringify({ type: 'finish' })}`,
          ]);
        }

        return makeSseResponse([
          `data: ${JSON.stringify({ type: 'start', messageId: 'msg-1' })}`,
          `data: ${JSON.stringify({ type: 'start-step' })}`,
          `data: ${JSON.stringify({ type: 'text-start', id: `txt-${callCount}` })}`,
          `data: ${JSON.stringify({ type: 'text-delta', id: `txt-${callCount}`, delta: `Still prose #${callCount}` })}`,
          `data: ${JSON.stringify({ type: 'text-end', id: `txt-${callCount}` })}`,
          `data: ${JSON.stringify({ type: 'finish-step' })}`,
          `data: ${JSON.stringify({ type: 'finish' })}`,
        ]);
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
      target: { value: 'Build a React dashboard' },
    });
    fireEvent.click(screen.getByTitle('Run prompt'));

    // 1 initial request + max 3 nudges = 4 requests total; 4th prose ending must NOT trigger a 5th request
    await waitFor(() => expect(capturedBodies.length).toBe(4), { timeout: 6000 });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(capturedBodies.length).toBe(4);

    // Every nudge goes through continuation path carrying the turnId (never resets as a new turn)
    expect(capturedBodies[0].turnId).toBeUndefined();
    expect(capturedBodies[1].turnId).toBe('turn-nudge-1');
    expect(capturedBodies[2].turnId).toBe('turn-nudge-1');
    expect(capturedBodies[3].turnId).toBe('turn-nudge-1');

    // App renders an unmet completion notice listing what is missing
    const notice = await screen.findByTestId('completion-notice');
    expect(notice.textContent).toMatch(/preview never started/i);

    // Also verify build failure last lines surface cleanly when unmet
    mockFilesAtom.set({
      '/home/project/package.json': {
        type: 'file',
        content: JSON.stringify({ name: 'demo', scripts: { dev: 'vite', build: 'vite build' } }),
        isBinary: false,
      },
      '/home/project/index.html': {
        type: 'file',
        content: '<!doctype html><html><body><div id="root"></div></body></html>',
        isBinary: false,
      },
    });
    expect(notice.textContent).toMatch(/Run the build script/i);
  });

  it('does not nudge when the user presses Stop', async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];

    let abortStream!: () => void;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('/api/chat') && init?.method?.toUpperCase() === 'POST') {
        const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
        capturedBodies.push(body);

        const signal = init.signal;

        const stream = new ReadableStream({
          start(controller) {
            const enc = new TextEncoder();
            controller.enqueue(enc.encode(`data: ${JSON.stringify({ type: 'start', messageId: 'msg-stop' })}\n\n`));
            controller.enqueue(
              enc.encode(
                `data: ${JSON.stringify({ type: 'data-turn', data: { turnId: 'turn-stop-1', status: 'active' }, transient: true })}\n\n`,
              ),
            );
            controller.enqueue(enc.encode(`data: ${JSON.stringify({ type: 'start-step' })}\n\n`));
            controller.enqueue(
              enc.encode(
                `data: ${JSON.stringify({ type: 'tool-input-available', toolCallId: 'plan-stop', toolName: 'agent_plan', input: { goal: 'Build', steps: ['Write'], criteria: [{ id: 'c1', description: 'Built' }], requiresPreview: true }, providerExecuted: true })}\n\n`,
              ),
            );
            controller.enqueue(
              enc.encode(
                `data: ${JSON.stringify({ type: 'tool-output-available', toolCallId: 'plan-stop', output: { plan: { goal: 'Build', steps: ['Write'], criteria: [{ id: 'c1', description: 'Built' }], requiresPreview: true } }, providerExecuted: true })}\n\n`,
              ),
            );
            controller.enqueue(enc.encode(`data: ${JSON.stringify({ type: 'text-start', id: 'txt-s' })}\n\n`));
            controller.enqueue(
              enc.encode(`data: ${JSON.stringify({ type: 'text-delta', id: 'txt-s', delta: 'Working on it...' })}\n\n`),
            );

            abortStream = () => {
              try {
                controller.close();
              } catch {
                // already closed
              }
            };
            signal?.addEventListener('abort', abortStream);
          },
        });

        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
        });
      }

      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    const { container } = render(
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
      target: { value: 'Build a React dashboard' },
    });
    fireEvent.click(screen.getByTitle('Run prompt'));

    await waitFor(() => expect(screen.getByText('Working on it...')).toBeTruthy(), { timeout: 5000 });

    const stopButton = await waitFor(
      () => {
        const icon = container.querySelector('.i-ph\\:stop-circle-bold');
        const btn = icon?.closest('button');
        expect(btn).toBeTruthy();

        return btn as HTMLButtonElement;
      },
      { timeout: 5000 },
    );
    fireEvent.click(stopButton);
    abortStream?.();

    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(capturedBodies).toHaveLength(1);
  });

  it('does not nudge after budget_exceeded and keeps the step-limit message visible', async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('/api/chat') && init?.method?.toUpperCase() === 'POST') {
        const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
        capturedBodies.push(body);

        return makeSseResponse([
          `data: ${JSON.stringify({ type: 'start', messageId: 'msg-budget' })}`,
          `data: ${JSON.stringify({ type: 'data-turn', data: { turnId: 'turn-budget-1', status: 'budget_exceeded' }, transient: true })}`,
          `data: ${JSON.stringify({ type: 'start-step' })}`,
          `data: ${JSON.stringify({ type: 'text-start', id: 'txt-b' })}`,
          `data: ${JSON.stringify({ type: 'text-delta', id: 'txt-b', delta: TURN_BUDGET_EXCEEDED_MESSAGE })}`,
          `data: ${JSON.stringify({ type: 'text-end', id: 'txt-b' })}`,
          `data: ${JSON.stringify({ type: 'finish-step' })}`,
          `data: ${JSON.stringify({ type: 'finish' })}`,
        ]);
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
      target: { value: 'Build a React dashboard' },
    });
    fireEvent.click(screen.getByTitle('Run prompt'));

    await waitFor(() => expect(screen.getByText(TURN_BUDGET_EXCEEDED_MESSAGE)).toBeTruthy(), { timeout: 5000 });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(capturedBodies).toHaveLength(1);
  });

  it('shows failed build last lines and missing preview in completion notice when build failed before ending unmet', async () => {
    let callCount = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('/api/chat') && init?.method?.toUpperCase() === 'POST') {
        callCount += 1;

        return makeSseResponse([
          `data: ${JSON.stringify({ type: 'start', messageId: 'msg-fail-1' })}`,
          `data: ${JSON.stringify({ type: 'data-turn', data: { turnId: 'turn-fail-1', status: 'active' }, transient: true })}`,
          `data: ${JSON.stringify({ type: 'start-step' })}`,
          `data: ${JSON.stringify({ type: 'tool-input-available', toolCallId: 'plan-f1', toolName: 'agent_plan', input: { goal: 'Build', steps: ['Write'], criteria: [{ id: 'c1', description: 'Built' }], requiresPreview: true }, providerExecuted: true })}`,
          `data: ${JSON.stringify({ type: 'tool-output-available', toolCallId: 'plan-f1', output: { plan: { goal: 'Build', steps: ['Write'], criteria: [{ id: 'c1', description: 'Built' }], requiresPreview: true } }, providerExecuted: true })}`,
          `data: ${JSON.stringify({
            type: 'tool-input-available',
            toolCallId: 'build-f1',
            toolName: 'project_run_command',
            input: { command: 'npm run build' },
            providerExecuted: true,
          })}`,
          `data: ${JSON.stringify({
            type: 'tool-output-available',
            toolCallId: 'build-f1',
            output: {
              processId: 'b1',
              command: 'npm run build',
              status: 'exited',
              exitCode: 1,
              output: 'line 1\nError: Cannot resolve module ./Missing\nBuild failed cleanly',
            },
            providerExecuted: true,
          })}`,
          `data: ${JSON.stringify({ type: 'finish-step' })}`,
          `data: ${JSON.stringify({ type: 'start-step' })}`,
          `data: ${JSON.stringify({ type: 'text-start', id: `txt-f-${callCount}` })}`,
          `data: ${JSON.stringify({ type: 'text-delta', id: `txt-f-${callCount}`, delta: 'Hit a build issue.' })}`,
          `data: ${JSON.stringify({ type: 'text-end', id: `txt-f-${callCount}` })}`,
          `data: ${JSON.stringify({ type: 'finish-step' })}`,
          `data: ${JSON.stringify({ type: 'finish' })}`,
        ]);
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
      target: { value: 'Build a React dashboard' },
    });
    fireEvent.click(screen.getByTitle('Run prompt'));

    const notice = await screen.findByTestId('completion-notice', {}, { timeout: 6000 });
    expect(notice.textContent).toContain('The preview never started.');
    expect(notice.textContent).toContain('The build failed:');
    expect(notice.textContent).toContain('Error: Cannot resolve module ./Missing');
  });
});
