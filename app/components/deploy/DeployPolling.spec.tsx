import { act, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VercelDeploymentLink } from '~/components/chat/VercelDeploymentLink.client';
import { useVercelDeploy } from '~/components/deploy/VercelDeploy.client';
import { useMCPStore } from '~/lib/stores/mcp';
import { vercelConnection } from '~/lib/stores/vercel';

const { handleDeployAction } = vi.hoisted(() => ({
  handleDeployAction: vi.fn(),
}));

vi.mock('react-toastify', () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
  },
}));

vi.mock('~/lib/persistence/useChatHistory', async () => {
  const { atom } = await import('nanostores');
  return { chatId: atom('chat-123') };
});

vi.mock('~/lib/webcontainer', () => ({
  webcontainer: Promise.resolve({
    fs: {
      readdir: vi.fn(async (dir: string) => {
        if (dir === '/dist') {
          return [{ name: 'index.html', isFile: () => true, isDirectory: () => false }];
        }

        if (dir === '.' || dir === '/home/project') {
          return [{ name: 'index.html', isFile: () => true, isDirectory: () => false }];
        }

        throw new Error('not found');
      }),
      readFile: vi.fn(async () => '<h1>Hello</h1>'),
    },
  }),
}));

vi.mock('~/lib/stores/workbench', async () => {
  const { map } = await import('nanostores');

  const buildRunner = {
    addAction: vi.fn(),
    runAction: vi.fn(async () => undefined),
    buildOutput: { exitCode: 0, path: '/home/project/dist', output: '' },
    handleDeployAction,
  };

  return {
    workbenchStore: {
      firstArtifact: { id: 'art-1', runner: buildRunner },
      artifacts: map({
        'art-1': { id: 'art-1', runner: buildRunner },
        'deploy-vercel-project': { id: 'deploy-vercel-project', runner: buildRunner },
      }),
      addArtifact: vi.fn(),
    },
  };
});

describe('Vercel client deploy polling and header token transport (Fix F / Override 3)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    handleDeployAction.mockReset();
    localStorage.clear();
    vercelConnection.set({
      user: { id: 'u1', username: 'builder', email: 'b@orix.studio', avatar: null, name: 'Builder' } as never,
      token: 'vercel-pat-secret',
      stats: undefined,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('polls when /api/vercel-deploy returns pending, never puts token in URL query string, and completes on ready', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      // 1. Initial deploy POST -> pending
      .mockResolvedValueOnce(
        Response.json({
          status: 'pending',
          deploymentId: 'dpl_1',
          projectId: 'prj_1',
          project: { id: 'prj_1', name: 'my-app', url: 'https://my-app.vercel.app' },
          deploy: { id: 'dpl_1', state: 'BUILDING', url: 'https://my-app-preview.vercel.app' },
        }),
      )
      // 2. First poll -> pending
      .mockResolvedValueOnce(
        Response.json({
          status: 'pending',
          deploymentId: 'dpl_1',
          projectId: 'prj_1',
          project: { id: 'prj_1', name: 'my-app', url: 'https://my-app.vercel.app' },
          deploy: { id: 'dpl_1', state: 'BUILDING', url: 'https://my-app-preview.vercel.app' },
        }),
      )
      // 3. Second poll -> ready
      .mockResolvedValueOnce(
        Response.json({
          status: 'ready',
          deploymentId: 'dpl_1',
          projectId: 'prj_1',
          project: { id: 'prj_1', name: 'my-app', url: 'https://my-app.vercel.app' },
          deploy: { id: 'dpl_1', state: 'READY', url: 'https://my-app.vercel.app' },
        }),
      );

    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() => useVercelDeploy());

    let deployResultPromise!: Promise<boolean>;
    act(() => {
      deployResultPromise = result.current.handleVercelDeploy();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });

    const success = await deployResultPromise;
    expect(success).toBe(true);
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(3);

    for (const [url, init] of fetchMock.mock.calls) {
      expect(String(url)).not.toContain('token=');
      expect(String(url)).not.toContain('vercel-pat-secret');

      if (String(url).includes('/api/vercel-deploy') && (!init?.method || init.method === 'GET')) {
        expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer vercel-pat-secret');
      }
    }

    expect(handleDeployAction).toHaveBeenLastCalledWith('complete', 'complete', {
      url: 'https://my-app.vercel.app',
      source: 'vercel',
    });
  });

  it('VercelDeploymentLink fallback sends token in Authorization header and never in query string', async () => {
    vi.useRealTimers();
    localStorage.setItem('vercel-project-chat-123', 'prj_saved_1');
    useMCPStore.setState((state) => ({
      ...state,
      isInitialized: true,
      settings: {
        ...state.settings,
        connectorEnabled: { ...state.settings.connectorEnabled, vercel: true },
      },
    }));

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ projects: [] }))
      .mockResolvedValueOnce(
        Response.json({
          status: 'pending',
          deploymentId: 'dpl_2',
          projectId: 'prj_saved_1',
          project: { id: 'prj_saved_1', name: 'saved', url: 'https://saved.vercel.app' },
          deploy: { id: 'dpl_2', state: 'BUILDING', url: 'https://saved-build.vercel.app' },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          status: 'ready',
          deploymentId: 'dpl_2',
          projectId: 'prj_saved_1',
          project: { id: 'prj_saved_1', name: 'saved', url: 'https://saved.vercel.app' },
          deploy: { id: 'dpl_2', state: 'READY', url: 'https://saved.vercel.app' },
        }),
      );

    vi.stubGlobal('fetch', fetchMock);

    render(<VercelDeploymentLink />);

    await waitFor(
      () => {
        const apiCalls = fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/vercel-deploy'));
        expect(apiCalls.length).toBeGreaterThanOrEqual(2);
      },
      { timeout: 6_000 },
    );

    const apiCalls = fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/vercel-deploy'));

    for (const [url, init] of apiCalls) {
      expect(String(url)).not.toContain('token=');
      expect(String(url)).not.toContain('vercel-pat-secret');
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer vercel-pat-secret');
    }
  }, 8_000);

  it('deploys a plain static site when firstArtifact is missing without requiring npm run build', async () => {
    vi.useRealTimers();

    const { workbenchStore } = await import('~/lib/stores/workbench');
    const prevFirstArtifact = workbenchStore.firstArtifact;
    (workbenchStore as { firstArtifact: unknown }).firstArtifact = undefined;

    const webcontainerMod = await import('~/lib/webcontainer');
    const container = await webcontainerMod.webcontainer;
    const origReaddir = container.fs.readdir;
    const origReadFile = container.fs.readFile;

    container.fs.readdir = vi.fn(async (dir: string) => {
      if (dir === '.' || dir === '/home/project') {
        return [{ name: 'index.html', isFile: () => true, isDirectory: () => false }];
      }

      throw new Error('ENOENT');
    }) as never;

    container.fs.readFile = vi.fn(async (filePath: string) => {
      if (filePath.includes('package.json')) {
        throw new Error('ENOENT');
      }

      return '<h1>Static Coffee</h1>';
    }) as never;

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      Response.json({
        status: 'ready',
        deploymentId: 'dpl_static',
        projectId: 'prj_static',
        project: { id: 'prj_static', name: 'static-site', url: 'https://static-site.vercel.app' },
        deploy: { id: 'dpl_static', state: 'READY', url: 'https://static-site.vercel.app' },
      }),
    );

    vi.stubGlobal('fetch', fetchMock);

    try {
      const { result } = renderHook(() => useVercelDeploy());

      let ok = false;

      await act(async () => {
        ok = await result.current.handleVercelDeploy();
      });

      expect(ok).toBe(true);
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/vercel-deploy',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('"index.html":"<h1>Static Coffee</h1>"'),
        }),
      );
    } finally {
      (workbenchStore as { firstArtifact: unknown }).firstArtifact = prevFirstArtifact;
      container.fs.readdir = origReaddir;
      container.fs.readFile = origReadFile;
    }
  });
});
