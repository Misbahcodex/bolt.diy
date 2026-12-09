// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
import type { WebContainer } from '@webcontainer/api';
import React from 'react';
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
vi.mock('./InspectorPanel', () => ({ InspectorPanel: () => null }));
vi.mock('./PortDropdown', () => ({ PortDropdown: () => null }));
vi.mock('./ScreenshotSelector', () => ({ ScreenshotSelector: () => null }));
vi.mock('~/components/workbench/ExpoQrModal', () => ({ ExpoQrModal: () => null }));

import { Preview } from './Preview';
import { workbenchStore } from '~/lib/stores/workbench';

describe('Preview iframe reload behavior', () => {
  if (typeof window !== 'undefined' && typeof window.matchMedia !== 'function') {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  }

  afterEach(() => {
    vi.useRealTimers();
    workbenchStore.previewsStore.reset();
  });

  it('reloads the iframe cleanly via key change while staying on the same port and baseUrl', async () => {
    vi.useFakeTimers();

    try {
      await Promise.resolve();

      for (const cb of portListeners) {
        cb(3000, 'open', 'https://preview3000.local-credentialless.webcontainer-api.io');
      }

      render(React.createElement(Preview));

      const firstIframe = screen.getByTitle('preview') as HTMLIFrameElement;
      expect(firstIframe.getAttribute('src')).toBe('https://preview3000.local-credentialless.webcontainer-api.io');

      await act(async () => {
        workbenchStore.previewsStore.refreshAllPreviews();
        await vi.advanceTimersByTimeAsync(400);
      });

      const secondIframe = screen.getByTitle('preview') as HTMLIFrameElement;
      expect(secondIframe).not.toBe(firstIframe);
      expect(secondIframe.getAttribute('src')).toBe('https://preview3000.local-credentialless.webcontainer-api.io');
      expect(workbenchStore.previews.get()).toHaveLength(1);
      expect(workbenchStore.previews.get()[0].port).toBe(3000);
    } finally {
      vi.useRealTimers();
    }
  });
});
