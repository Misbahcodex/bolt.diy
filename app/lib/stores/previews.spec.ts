import type { WebContainer } from '@webcontainer/api';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { portListeners, wcMock } = vi.hoisted(() => {
  const portCallbacks = new Set<(port: number, type: 'open' | 'close', url: string) => void>();

  return {
    portListeners: portCallbacks,
    wcMock: {
      workdir: '/home/project',
      internal: { watchPaths: vi.fn() },
      on: vi.fn((event: string, cb: (...args: any[]) => void) => {
        if (event === 'port') {
          portCallbacks.add(cb);
        }
      }),
    },
  };
});

vi.mock('~/lib/webcontainer', () => ({
  webcontainer: Promise.resolve(wcMock as unknown as WebContainer),
}));
vi.mock('~/lib/persistence', () => ({
  description: { get: () => undefined, set: vi.fn(), subscribe: () => () => undefined },
}));

import { usePreviewStore } from './previews';
import { workbenchStore } from './workbench';

describe('PreviewsStore and usePreviewStore', () => {
  afterEach(() => {
    vi.useRealTimers();
    workbenchStore.previewsStore.reset();
  });

  it('usePreviewStore returns the exact same instance as workbenchStore', () => {
    expect(usePreviewStore()).toBe((workbenchStore as unknown as { previewsStore: unknown }).previewsStore);
  });

  it('does not create duplicate preview entries when the same port is reported multiple times', async () => {
    await Promise.resolve();

    for (const cb of portListeners) {
      cb(3000, 'open', 'https://abc123.local-credentialless.webcontainer-api.io');
      cb(3000, 'open', 'https://abc123.local-credentialless.webcontainer-api.io');
    }

    expect(workbenchStore.previews.get()).toHaveLength(1);
    expect(workbenchStore.previews.get()[0]).toMatchObject({
      port: 3000,
      ready: true,
      baseUrl: 'https://abc123.local-credentialless.webcontainer-api.io',
    });
  });

  it('refreshAllPreviews increments reloadCounter while keeping the same port, baseUrl, and ready state', async () => {
    vi.useFakeTimers();

    try {
      await Promise.resolve();

      for (const cb of portListeners) {
        cb(3000, 'open', 'http://localhost:3000');
      }

      const store = workbenchStore.previewsStore as unknown as {
        reloadCounter: { get: () => number };
        refreshAllPreviews: () => void;
      };

      const beforeCounter = store.reloadCounter.get();

      store.refreshAllPreviews();
      await vi.advanceTimersByTimeAsync(400);

      expect(store.reloadCounter.get()).toBeGreaterThan(beforeCounter);
      expect(workbenchStore.previews.get()).toHaveLength(1);
      expect(workbenchStore.previews.get()[0]).toMatchObject({
        port: 3000,
        ready: true,
        baseUrl: 'http://localhost:3000',
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
