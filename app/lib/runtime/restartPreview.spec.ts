import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockCallProjectMcpTool,
  mockGetProjectProcessSnapshot,
  mockStopAllProjectProcesses,
  mockBoltStop,
  mockReaddir,
  mockFilesAtom,
  mockPreviewsAtom,
  mockAlertAtom,
  mockProjectGenerationAtom,
  mockChatIdAtom,
} = vi.hoisted(() => {
  const createTestAtom = <T>(initial: T) => {
    let value = initial;

    return {
      get: () => value,
      set: (next: T) => {
        value = next;
      },
      listen: () => () => undefined,
    };
  };

  return {
    mockCallProjectMcpTool: vi.fn(),
    mockGetProjectProcessSnapshot: vi.fn<
      () => {
        hasRunningInstall: boolean;
        hasRunningDevServer: boolean;
        hasRunningStaticServer?: boolean;
        runningStaticProcessIds?: string[];
        lastInstalledPackageJson?: string;
      }
    >(() => ({
      hasRunningInstall: false,
      hasRunningDevServer: false,
      hasRunningStaticServer: false,
      lastInstalledPackageJson: undefined,
    })),
    mockStopAllProjectProcesses: vi.fn(async () => undefined),
    mockBoltStop: vi.fn(async () => undefined),
    mockReaddir: vi.fn<() => Promise<string[]>>(),
    mockFilesAtom: createTestAtom<import('~/lib/stores/files').FileMap>({}),
    mockPreviewsAtom: createTestAtom<Array<{ port: number; ready: boolean; baseUrl: string }>>([]),
    mockAlertAtom: createTestAtom<import('~/types/actions').ActionAlert | undefined>(undefined),
    mockProjectGenerationAtom: createTestAtom<number>(1),
    mockChatIdAtom: createTestAtom<string>('restart-chat'),
  };
});

vi.mock('~/lib/webcontainer', () => ({
  webcontainer: Promise.resolve({
    workdir: '/home/project',
    fs: { readdir: mockReaddir },
  }),
}));
vi.mock('~/lib/persistence/useChatHistory', () => ({ chatId: mockChatIdAtom }));
vi.mock('~/lib/stores/workbench', () => ({
  workbenchStore: {
    projectGeneration: mockProjectGenerationAtom,
    files: mockFilesAtom,
    previews: mockPreviewsAtom,
    actionAlert: mockAlertAtom,
    boltTerminal: { stop: mockBoltStop, hasRunningDevServer: () => false },
    clearAlert: () => mockAlertAtom.set(undefined),
  },
}));
vi.mock('./projectMcp', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./projectMcp')>();

  return {
    ...actual,
    callProjectMcpTool: mockCallProjectMcpTool,
    getProjectProcessSnapshot: mockGetProjectProcessSnapshot,
    stopAllProjectProcesses: mockStopAllProjectProcesses,
  };
});

import { restartProjectPreview } from './restartPreview';
import { projectStartupState, setProjectStartupStateForTest } from '~/lib/stores/projectStartup';

const PKG_JSON = JSON.stringify({ name: 'demo', scripts: { dev: 'vite' } });

describe('restartProjectPreview', () => {
  beforeEach(() => {
    mockCallProjectMcpTool.mockReset();
    mockStopAllProjectProcesses.mockClear();
    mockAlertAtom.set(undefined);
    mockPreviewsAtom.set([]);
    mockProjectGenerationAtom.set(1);
    setProjectStartupStateForTest({ phase: 'failed', generation: 1, error: 'Timed out' });
    mockGetProjectProcessSnapshot.mockReturnValue({
      hasRunningInstall: false,
      hasRunningDevServer: false,
      lastInstalledPackageJson: undefined,
    });
    mockCallProjectMcpTool.mockResolvedValue({
      structuredContent: { processId: 'p-1', status: 'exited', exitCode: 0, output: 'ok' },
    });
  });

  it('stops tracked processes, resets state, and runs install+dev when node_modules is missing', async () => {
    mockFilesAtom.set({
      '/home/project/package.json': { type: 'file', content: PKG_JSON, isBinary: false },
    });
    mockReaddir.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));

    await restartProjectPreview();

    expect(mockStopAllProjectProcesses).toHaveBeenCalledTimes(1);

    const runCalls = mockCallProjectMcpTool.mock.calls.filter(([name]) => name === 'project_run_command');
    expect(runCalls.map(([, args]) => (args as { purpose: string }).purpose)).toEqual(['install', 'run']);
    expect(projectStartupState.get().phase).not.toBe('failed');
  });

  it('skips install and starts only dev server when node_modules exists and package.json is unchanged', async () => {
    mockFilesAtom.set({
      '/home/project/package.json': { type: 'file', content: PKG_JSON, isBinary: false },
    });
    mockReaddir.mockResolvedValue(['vite']);
    mockGetProjectProcessSnapshot.mockReturnValue({
      hasRunningInstall: false,
      hasRunningDevServer: false,
      lastInstalledPackageJson: PKG_JSON,
    });

    await restartProjectPreview();

    expect(mockStopAllProjectProcesses).toHaveBeenCalledTimes(1);

    const runCalls = mockCallProjectMcpTool.mock.calls.filter(([name]) => name === 'project_run_command');
    expect(runCalls).toHaveLength(1);
    expect(runCalls[0][1]).toMatchObject({ command: 'npm run dev', purpose: 'run' });
  });
});
