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

vi.mock('~/lib/webcontainer', () => ({
  webcontainer: Promise.resolve(wcMock as unknown as WebContainer),
}));
vi.mock('~/lib/persistence', () => ({
  description: { get: () => undefined, set: vi.fn(), subscribe: () => () => undefined },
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
vi.mock('~/components/chat/chatExportAndImport/ExportChatButton', () => ({
  ExportChatButton: () => null,
}));
vi.mock('react-resizable-panels', () => ({
  Group: ({ children }: { children: React.ReactNode }) => React.createElement('div', null, children),
  Panel: ({ children }: { children: React.ReactNode }) => React.createElement('div', null, children),
  Separator: () => null,
}));

import { Workbench } from './Workbench.client';
import { workbenchStore } from '~/lib/stores/workbench';

describe('Workbench view auto-switch and manual choice', () => {
  afterEach(() => {
    workbenchStore.currentView.set('code');
    workbenchStore.userSelectedView.set(undefined);
    workbenchStore.previewsStore.reset();
  });

  it('auto-switches to preview when a preview becomes ready unless user chose a view in the turn', async () => {
    render(React.createElement(Workbench, { chatStarted: true, isStreaming: false }));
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

    // User clicks Code -> sticks for this turn and blocks later ready preview auto-switches
    const codeBtn = screen.getByRole('button', { name: 'Code' });
    fireEvent.click(codeBtn);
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
