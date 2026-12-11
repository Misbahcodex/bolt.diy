// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { WebContainer } from '@webcontainer/api';
import { atom } from 'nanostores';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { wcMock } = vi.hoisted(() => ({
  wcMock: {
    workdir: '/home/project',
    internal: { watchPaths: vi.fn() },
    on: vi.fn(),
  },
}));

vi.mock('remix-utils/client-only', () => ({
  ClientOnly: ({ children }: { children: () => React.ReactNode }) => <>{children()}</>,
}));
vi.mock('~/components/workbench/ExpoQrModal', () => ({
  ExpoQrModal: () => null,
}));
vi.mock('~/lib/webcontainer', () => ({
  webcontainer: Promise.resolve(wcMock as unknown as WebContainer),
}));
vi.mock('~/lib/persistence', () => ({
  description: {
    get: () => undefined,
    set: vi.fn(),
    subscribe: () => () => undefined,
    listen: () => () => undefined,
  },
}));
vi.mock('~/lib/persistence/ChatDescription.client', () => ({
  ChatDescription: () => null,
}));
vi.mock('~/components/deploy/DeployButton', () => ({
  DeployButton: () => null,
}));
vi.mock('~/components/header/ReportBugPanel', () => ({
  ReportBugPanel: () => null,
}));
vi.mock('~/lib/hooks', () => ({ default: () => false }));
vi.mock('~/lib/stores/streaming', () => ({
  streamingState: atom(false),
}));
vi.mock('./EditorPanel', () => ({ EditorPanel: () => React.createElement('div', { 'data-testid': 'editor-panel' }) }));
vi.mock('./DiffView', () => ({ DiffView: () => React.createElement('div', { 'data-testid': 'diff-view' }) }));
vi.mock('./Preview', () => ({ Preview: () => React.createElement('div', { 'data-testid': 'preview-panel' }) }));
vi.mock('./terminal/TerminalTabs', () => ({
  DEFAULT_TERMINAL_SIZE: 25,
  TerminalTabs: () => null,
}));
vi.mock('react-resizable-panels', () => ({
  Group: ({ children }: { children: React.ReactNode }) => React.createElement('div', null, children),
  Panel: ({ children }: { children: React.ReactNode }) => React.createElement('div', null, children),
  Separator: () => null,
}));

import { Workbench } from './Workbench.client';
import { OrixHeader } from '~/components/header/OrixHeader';
import { chatStore } from '~/lib/stores/chat';
import { workbenchStore } from '~/lib/stores/workbench';

describe('Workbench view auto-switch and manual choice', () => {
  afterEach(() => {
    chatStore.setKey('started', false);
    workbenchStore.currentView.set('code');
    workbenchStore.userSelectedView.set(undefined);
    workbenchStore.previewsStore.reset();
  });

  it('auto-switches to preview when a preview becomes ready unless user chose a view in the turn', async () => {
    chatStore.setKey('started', true);
    render(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(OrixHeader),
        React.createElement(Workbench, { chatStarted: true, isStreaming: false }),
      ),
    );
    expect(workbenchStore.currentView.get()).toBe('code');

    // A non-ready port open must NOT switch yet; once ready: true arrives, switch to preview
    act(() => {
      workbenchStore.previews.set([{ port: 3000, ready: false, baseUrl: 'http://localhost:3000' }]);
    });
    expect(workbenchStore.currentView.get()).toBe('code');

    act(() => {
      workbenchStore.previews.set([{ port: 3000, ready: true, baseUrl: 'http://localhost:3000' }]);
    });
    expect(workbenchStore.currentView.get()).toBe('preview');

    // User clicks Code tab in the project bar -> sticks for this turn and blocks later ready preview auto-switches
    const codeTab = screen.getByRole('tab', { name: 'Code' });
    fireEvent.click(codeTab);
    expect(workbenchStore.currentView.get()).toBe('code');
    expect(workbenchStore.userSelectedView.get()).toBe('code');

    act(() => {
      workbenchStore.previews.set([]);
    });
    act(() => {
      workbenchStore.previews.set([{ port: 3000, ready: true, baseUrl: 'http://localhost:3000' }]);
    });
    expect(workbenchStore.currentView.get()).toBe('code');
  });
});
