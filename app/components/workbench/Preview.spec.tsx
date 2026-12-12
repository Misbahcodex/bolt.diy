// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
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
vi.mock('./ScreenshotSelector', () => ({ ScreenshotSelector: () => null }));
vi.mock('~/components/workbench/ExpoQrModal', () => ({ ExpoQrModal: () => null }));

import { Preview } from './Preview';
import {
  markTurnFinishedForPreview,
  MISSING_PREVIEW_TIMEOUT_MS,
  resetProjectStartupState,
  setProjectStartupStateForTest,
  START_WATCHDOG_TIMEOUT_MS,
  tryBeginProjectStartup,
} from '~/lib/stores/projectStartup';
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
    setProjectStartupStateForTest?.({ phase: 'idle', generation: 0 });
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

  it('switches to 5174 automatically when 5173 closes while 5174 is open', async () => {
    await Promise.resolve();

    for (const cb of portListeners) {
      cb(5173, 'open', 'https://p5173.local-credentialless.webcontainer-api.io');
      cb(5174, 'open', 'https://p5174.local-credentialless.webcontainer-api.io');
    }

    render(React.createElement(Preview));
    expect((screen.getByTitle('preview') as HTMLIFrameElement).getAttribute('src')).toBe(
      'https://p5173.local-credentialless.webcontainer-api.io',
    );

    act(() => {
      for (const cb of portListeners) {
        cb(5173, 'close', 'https://p5173.local-credentialless.webcontainer-api.io');
      }
    });

    expect(screen.queryByText('No preview available')).toBeNull();
    expect((screen.getByTitle('preview') as HTMLIFrameElement).getAttribute('src')).toBe(
      'https://p5174.local-credentialless.webcontainer-api.io',
    );
  });

  it('switches to 5174 without losing preview when 5174 is at index 1 and index 0 (5173) closes', async () => {
    await Promise.resolve();

    for (const cb of portListeners) {
      cb(5173, 'open', 'https://p5173.local-credentialless.webcontainer-api.io');
      cb(5174, 'open', 'https://p5174.local-credentialless.webcontainer-api.io');
    }

    render(React.createElement(Preview));

    // User clicks 5174 (at array index 1), then 5173 (at array index 0) closes
    fireEvent.click(screen.getByText('5173').closest('button')!);
    fireEvent.click(screen.getByText('5174'));

    act(() => {
      for (const cb of portListeners) {
        cb(5173, 'close', 'https://p5173.local-credentialless.webcontainer-api.io');
      }
    });

    expect(screen.queryByTitle('preview')).not.toBeNull();
    expect((screen.getByTitle('preview') as HTMLIFrameElement).getAttribute('src')).toBe(
      'https://p5174.local-credentialless.webcontainer-api.io',
    );
  });

  it('keeps active selection pinned by port across preview array reordering', async () => {
    await Promise.resolve();

    for (const cb of portListeners) {
      cb(5173, 'open', 'https://p5173.local-credentialless.webcontainer-api.io');
      cb(5174, 'open', 'https://p5174.local-credentialless.webcontainer-api.io');
    }

    render(React.createElement(Preview));

    // Select 5174 explicitly in the port dropdown
    fireEvent.click(screen.getByText('5173').closest('button')!);
    fireEvent.click(screen.getByText('5174'));

    expect((screen.getByTitle('preview') as HTMLIFrameElement).getAttribute('src')).toBe(
      'https://p5174.local-credentialless.webcontainer-api.io',
    );

    // Reorder previews array ([5174, 5173] -> index 1 becomes index 0)
    act(() => {
      const current = [...workbenchStore.previews.get()].reverse();
      workbenchStore.previews.set(current);
    });

    expect((screen.getByTitle('preview') as HTMLIFrameElement).getAttribute('src')).toBe(
      'https://p5174.local-credentialless.webcontainer-api.io',
    );
  });

  it('shows "Starting preview..." while startup state is starting and "No preview available" when idle', () => {
    setProjectStartupStateForTest({ phase: 'starting', generation: 0, command: 'npm run dev' });

    render(React.createElement(Preview));
    expect(screen.queryByText('Starting preview...')).not.toBeNull();
    expect(screen.queryByText('No preview available')).toBeNull();

    act(() => {
      setProjectStartupStateForTest({ phase: 'idle', generation: 0 });
    });

    expect(screen.queryByText('No preview available')).not.toBeNull();
    expect(screen.queryByText('Starting preview...')).toBeNull();
  });

  it('shows Restart preview button when starting times out after 90s and restarts once cleanly when clicked', async () => {
    vi.useFakeTimers();

    const restartSpy = vi.fn(async () => undefined);

    try {
      const generation = workbenchStore.projectGeneration.get();
      tryBeginProjectStartup({
        source: 'startRestoredProject',
        kind: 'dev',
        command: 'npm run dev',
        generation,
      });

      render(React.createElement(Preview, { onRestartPreview: restartSpy } as any));
      expect(screen.queryByText('Starting preview...')).not.toBeNull();
      expect(screen.queryByRole('button', { name: 'Restart preview' })).toBeNull();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(START_WATCHDOG_TIMEOUT_MS);
      });

      const restartButtons = screen.getAllByRole('button', { name: 'Restart preview' });
      expect(restartButtons.length).toBeGreaterThanOrEqual(1);

      await act(async () => {
        fireEvent.click(restartButtons[0]);
      });

      expect(restartSpy).toHaveBeenCalledTimes(1);
    } finally {
      resetProjectStartupState(workbenchStore.projectGeneration.get());
      vi.useRealTimers();
    }
  });

  it('logs one info diagnostic line and reveals Restart preview after "No preview available" persists >20s', async () => {
    vi.useFakeTimers();

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    try {
      resetProjectStartupState(workbenchStore.projectGeneration.get());
      markTurnFinishedForPreview();

      render(React.createElement(Preview));
      expect(screen.queryByText('No preview available')).not.toBeNull();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(MISSING_PREVIEW_TIMEOUT_MS + 100);
      });

      const infoLines = logSpy.mock.calls
        .map((args) => args.map(String).join(' '))
        .filter((line) => line.includes('No preview available') && line.includes('trackedProcesses='));
      expect(infoLines).toHaveLength(1);
      expect(infoLines[0]).toContain('startupState=idle');
      expect(infoLines[0]).toContain('openPorts=[]');
      expect(screen.getAllByRole('button', { name: 'Restart preview' }).length).toBeGreaterThanOrEqual(1);
    } finally {
      logSpy.mockRestore();
      resetProjectStartupState(workbenchStore.projectGeneration.get());
      vi.useRealTimers();
    }
  });
});
