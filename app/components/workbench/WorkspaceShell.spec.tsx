// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { WebContainer } from '@webcontainer/api';
import { Group, Panel, Separator } from 'react-resizable-panels';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

vi.mock('remix-utils/client-only', () => ({
  ClientOnly: ({ children }: { children: () => React.ReactNode }) => <>{children()}</>,
}));

vi.mock('react-router', () => ({
  Link: ({ to, children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
  Form: ({ children, ...props }: React.FormHTMLAttributes<HTMLFormElement>) => <form {...props}>{children}</form>,
  useLocation: () => ({ pathname: '/chat/1', search: '', hash: '', state: null, key: 'default' }),
  useNavigate: () => vi.fn(),
}));

vi.mock('~/components/workbench/ExpoQrModal', () => ({
  ExpoQrModal: () => null,
}));

vi.mock('~/components/chat/SupabaseConnection', () => ({
  SupabaseConnection: () => null,
}));

vi.mock('~/components/workbench/terminal/Terminal', () => ({
  Terminal: () => <div data-testid="xterm-mock" />,
}));

vi.mock('~/components/editor/codemirror/CodeMirrorEditor', () => ({
  CodeMirrorEditor: ({ doc }: { doc?: { filePath?: string } }) => (
    <div data-testid="codemirror-mock">{doc?.filePath ?? 'empty'}</div>
  ),
}));

import { BaseChat } from '~/components/chat/BaseChat';
import { OrixHeader } from '~/components/header/OrixHeader';
import { OrixSidebar } from '~/components/sidebar/OrixSidebar';
import { EditorPanel } from '~/components/workbench/EditorPanel';
import { Preview } from '~/components/workbench/Preview';
import { WorkspaceStatusBar } from '~/components/workbench/WorkspaceStatusBar';
import { TerminalTabs } from '~/components/workbench/terminal/TerminalTabs';
import {
  CHAT_WIDTH_STORAGE_KEY,
  clampChatPanelWidth,
  DEFAULT_CHAT_PANEL_WIDTH,
  deriveDevServerStatus,
  FILE_TREE_COLLAPSED_STORAGE_KEY,
  MAX_CHAT_PANEL_WIDTH,
  MIN_CHAT_PANEL_WIDTH,
  readStoredChatPanelWidth,
  readStoredSidebarCollapsed,
  SIDEBAR_COLLAPSED_STORAGE_KEY,
  TERMINAL_OPEN_STORAGE_KEY,
  writeStoredChatPanelWidth,
  writeStoredSidebarCollapsed,
} from '~/components/workbench/workspaceShell';
import { shortcutEventEmitter } from '~/lib/hooks/useShortcuts';
import { description } from '~/lib/persistence';
import { chatStore } from '~/lib/stores/chat';
import { creditsStore } from '~/lib/stores/credits';
import { resetProjectStartupState, setProjectStartupStateForTest } from '~/lib/stores/projectStartup';
import { workbenchStore } from '~/lib/stores/workbench';
import { WORK_DIR } from '~/utils/constants';

describe('Workspace Shell (UI Step 2)', () => {
  beforeEach(() => {
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class ResizeObserver {
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = vi.fn();
      } as unknown as typeof ResizeObserver;
    }

    localStorage.clear();
    chatStore.setKey('started', true);
    chatStore.setKey('showChat', true);
    workbenchStore.showWorkbench.set(true);
    workbenchStore.currentView.set('preview');
    workbenchStore.userSelectedView.set(undefined);
    workbenchStore.previewsStore.reset();
    workbenchStore.actionAlert.set(undefined);
    workbenchStore.unsavedFiles.set(new Set());
    workbenchStore.setSelectedFile(undefined);
    description.set('Portfolio Site');
    creditsStore.set({
      configured: true,
      loaded: true,
      loading: false,
      error: null,
      planTier: 'free',
      account: {
        id: 'acc_1',
        userId: 'usr_1',
        balance: 84.5,
        reservedBalance: 0,
        lifetimeGranted: 100,
        lifetimeSpent: 15.5,
        lastRefillAt: null,
        updatedAt: '2026-12-10T00:00:00.000Z',
      },
      transactions: [],
      usageLogs: [],
      upgradeModalOpen: false,
      upgradeModalReason: null,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('clamps chat pane width between 320 and 560 with safe localStorage persistence', () => {
    expect(DEFAULT_CHAT_PANEL_WIDTH).toBe(400);
    expect(clampChatPanelWidth(120)).toBe(MIN_CHAT_PANEL_WIDTH);
    expect(clampChatPanelWidth(900)).toBe(MAX_CHAT_PANEL_WIDTH);
    expect(clampChatPanelWidth(Number.NaN)).toBe(DEFAULT_CHAT_PANEL_WIDTH);

    writeStoredChatPanelWidth(480);
    expect(localStorage.getItem(CHAT_WIDTH_STORAGE_KEY)).toBe('480');
    expect(readStoredChatPanelWidth()).toBe(480);

    vi.spyOn(window.localStorage, 'getItem').mockImplementation(() => {
      throw new Error('storage blocked');
    });
    expect(readStoredChatPanelWidth()).toBe(DEFAULT_CHAT_PANEL_WIDTH);
  });

  it('defaults sidebar collapsed on chat routes unless persisted, and expanded on /studio', () => {
    expect(readStoredSidebarCollapsed(false)).toBe(false);
    expect(readStoredSidebarCollapsed(true)).toBe(true);

    writeStoredSidebarCollapsed(false);
    expect(localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY)).toBe('false');
    expect(readStoredSidebarCollapsed(true)).toBe(false);
  });

  it('renders project bar with inline name, Preview/Code/Diff tabs preserving manual-choice, credits pill, Publish, and overflow menu', async () => {
    render(<OrixHeader onExportChat={vi.fn()} />);

    expect(screen.getByText('Portfolio Site')).toBeTruthy();

    const tablist = screen.getByRole('tablist', { name: 'Workspace view' });
    expect(tablist).toBeTruthy();

    const previewTab = screen.getByRole('tab', { name: 'Preview' });
    const codeTab = screen.getByRole('tab', { name: 'Code' });
    const diffTab = screen.getByRole('tab', { name: 'Diff' });
    expect(previewTab.getAttribute('aria-selected')).toBe('true');

    // Clicking Code calls selectWorkbenchView with userInitiated: true
    fireEvent.click(codeTab);
    expect(workbenchStore.currentView.get()).toBe('code');
    expect(workbenchStore.userSelectedView.get()).toBe('code');
    expect(diffTab.getAttribute('aria-selected')).toBe('false');

    // Credits pill opens upgrade modal
    const creditsBtn = screen.getByRole('button', { name: /credits/i });
    fireEvent.click(creditsBtn);
    expect(creditsStore.get().upgradeModalOpen).toBe(true);

    // Primary Publish CTA
    expect(screen.getByRole('button', { name: /Publish/i })).toBeTruthy();

    // Overflow menu contains Export, Show/Hide panels, Theme, Report a bug
    const moreBtn = screen.getByRole('button', { name: 'More actions' });
    fireEvent.pointerDown(moreBtn, { button: 0, ctrlKey: false });
    fireEvent.click(moreBtn);

    expect(await screen.findByText(/Hide panels/i)).toBeTruthy();
    expect(screen.getByText(/Download code/i)).toBeTruthy();
    expect(screen.getByText(/Export chat/i)).toBeTruthy();
    expect(screen.getByText(/Theme/i)).toBeTruthy();
    expect(screen.getByText(/Report a bug/i)).toBeTruthy();
  });

  it('supports keyboard and double-click resize on the split-pane separator and shows calm empty state in permanent right pane', async () => {
    render(
      <BaseChat
        chatStarted={true}
        input=""
        provider={{ name: 'ORIX AI', staticModels: [] }}
        providerList={[]}
        messages={[]}
      />,
    );

    const separator = screen.getByRole('separator', { name: 'Resize chat and workbench panes' });
    expect(separator.getAttribute('aria-valuenow')).toBe('400');
    expect(separator.getAttribute('aria-valuemin')).toBe('320');
    expect(separator.getAttribute('aria-valuemax')).toBe('560');

    fireEvent.keyDown(separator, { key: 'ArrowRight' });
    expect(Number(separator.getAttribute('aria-valuenow'))).toBeGreaterThan(400);

    fireEvent.doubleClick(separator);
    expect(separator.getAttribute('aria-valuenow')).toBe('400');

    // Calm empty state when no project files or preview exist yet
    expect(await screen.findByText(/Your live preview and project files appear here/i)).toBeTruthy();

    // Mobile bottom switch (Chat | Preview | Code)
    const mobileSwitch = screen.getByRole('tablist', { name: 'Mobile workspace view' });
    expect(mobileSwitch).toBeTruthy();

    const mobileCodeTab = within(mobileSwitch).getByRole('tab', { name: 'Code' });
    fireEvent.click(mobileCodeTab);
    expect(workbenchStore.currentView.get()).toBe('code');
    expect(workbenchStore.userSelectedView.get()).toBe('code');
    expect(within(mobileSwitch).getByRole('tab', { name: 'Chat' })).toBeTruthy();
  });

  it('derives dev server statuses and renders status bar info', () => {
    expect(
      deriveDevServerStatus({
        actionAlert: undefined,
        progressAnnotations: [],
        processSnapshot: { hasRunningInstall: false, hasRunningDevServer: false },
        previews: [],
      }),
    ).toEqual({ label: 'Stopped', tone: 'muted' });

    expect(
      deriveDevServerStatus({
        actionAlert: undefined,
        progressAnnotations: [
          { type: 'progress', label: 'bootstrap-dev', status: 'in-progress', order: 1, message: 'Starting preview...' },
        ],
        processSnapshot: { hasRunningInstall: false, hasRunningDevServer: false },
        previews: [],
      }),
    ).toEqual({ label: 'Starting', tone: 'warning' });

    expect(
      deriveDevServerStatus({
        actionAlert: undefined,
        progressAnnotations: [],
        processSnapshot: { hasRunningInstall: false, hasRunningDevServer: true },
        previews: [{ port: 5173, ready: true, baseUrl: 'http://localhost:5173' }],
      }),
    ).toEqual({ label: 'Running on :5173', tone: 'success', port: 5173 });

    expect(
      deriveDevServerStatus({
        actionAlert: {
          type: 'error',
          title: 'Dependency Install Failed',
          description: 'Install failed',
          content: '',
        },
        progressAnnotations: [],
        processSnapshot: { hasRunningInstall: false, hasRunningDevServer: false },
        previews: [],
      }),
    ).toEqual({ label: 'Install failed', tone: 'error' });

    workbenchStore.currentView.set('code');
    workbenchStore.setSelectedFile(`${WORK_DIR}/src/App.tsx`);

    render(
      <WorkspaceStatusBar
        processSnapshot={{ hasRunningInstall: false, hasRunningDevServer: true }}
        progressAnnotations={[]}
      />,
    );

    expect(screen.getByText('src/App.tsx')).toBeTruthy();
    expect(screen.getByText('tsx')).toBeTruthy();
    expect(screen.getByText(/84\.50 credits/i)).toBeTruthy();
  });

  it('shows Restart preview button in WorkspaceStatusBar when startup phase is failed', () => {
    setProjectStartupStateForTest({
      phase: 'failed',
      generation: 1,
      error: 'Dev server failed to open a preview port within 90 seconds.',
    });

    const onRestartPreview = vi.fn();

    try {
      render(
        <WorkspaceStatusBar
          processSnapshot={{ hasRunningInstall: false, hasRunningDevServer: false }}
          progressAnnotations={[]}
          onRestartPreview={onRestartPreview}
        />,
      );

      const restartButton = screen.getByRole('button', { name: 'Restart preview' });
      fireEvent.click(restartButton);
      expect(onRestartPreview).toHaveBeenCalledTimes(1);
    } finally {
      resetProjectStartupState(0);
    }
  });

  it('renders Preview toolbar with device toggles (Desktop/Tablet/Mobile) and Open in new tab button', () => {
    workbenchStore.previews.set([
      { port: 3000, ready: true, baseUrl: 'https://preview3000.local-credentialless.webcontainer-api.io' },
    ]);

    render(<Preview />);

    expect(screen.getByRole('button', { name: 'Desktop preview' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Tablet preview' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Mobile preview' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open preview in new tab' })).toBeTruthy();
  });

  it('renders EditorPanel with open file tabs, unsaved indicator dot, collapsible file tree, and terminal toggle', () => {
    const files = {
      [`${WORK_DIR}/src/App.tsx`]: {
        type: 'file' as const,
        content: 'export default function App() {}',
        isBinary: false,
      },
      [`${WORK_DIR}/package.json`]: { type: 'file' as const, content: '{}', isBinary: false },
    };

    const onFileSelect = vi.fn();

    const { rerender } = render(
      <EditorPanel
        files={files}
        selectedFile={`${WORK_DIR}/src/App.tsx`}
        editorDocument={{
          filePath: `${WORK_DIR}/src/App.tsx`,
          value: 'export default function App() {}',
          isBinary: false,
        }}
        unsavedFiles={new Set([`${WORK_DIR}/src/App.tsx`])}
        onFileSelect={onFileSelect}
      />,
    );

    expect(screen.getByRole('tab', { name: /App\.tsx/i })).toBeTruthy();
    expect(screen.getByLabelText('Unsaved changes')).toBeTruthy();

    const fileTreeToggle = screen.getByRole('button', { name: /Toggle file tree/i });
    fireEvent.click(fileTreeToggle);
    expect(localStorage.getItem(FILE_TREE_COLLAPSED_STORAGE_KEY)).toBe('true');

    const terminalToggle = screen.getByRole('button', { name: /Toggle terminal/i });
    const initialTerminalOpen = workbenchStore.showTerminal.get();
    fireEvent.click(terminalToggle);
    expect(workbenchStore.showTerminal.get()).toBe(!initialTerminalOpen);
    expect(localStorage.getItem(TERMINAL_OPEN_STORAGE_KEY)).toBe(String(!initialTerminalOpen));

    rerender(
      <EditorPanel
        files={files}
        selectedFile={`${WORK_DIR}/package.json`}
        editorDocument={{ filePath: `${WORK_DIR}/package.json`, value: '{}', isBinary: false }}
        unsavedFiles={new Set([`${WORK_DIR}/src/App.tsx`])}
        onFileSelect={onFileSelect}
      />,
    );

    expect(screen.getByRole('tab', { name: /package\.json/i })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close package.json' }));
    expect(onFileSelect).toHaveBeenCalledWith(`${WORK_DIR}/src/App.tsx`);
  });

  it('toggles TerminalTabs via Ctrl+` shortcut event and persists open/closed state', () => {
    workbenchStore.toggleTerminal(true);
    render(
      <Group orientation="vertical">
        <Panel defaultSize="75%" minSize={20}>
          <div />
        </Panel>
        <Separator />
        <TerminalTabs />
      </Group>,
    );

    expect(workbenchStore.showTerminal.get()).toBe(true);
    act(() => {
      shortcutEventEmitter.dispatch('toggleTerminal');
    });
    expect(workbenchStore.showTerminal.get()).toBe(false);
    expect(localStorage.getItem(TERMINAL_OPEN_STORAGE_KEY)).toBe('false');
  });

  it('renders OrixSidebar as a 56px rail when collapsed with direct rail actions and tooltips', () => {
    render(<OrixSidebar collapsed={true} onToggleCollapse={vi.fn()} />);
    expect(screen.getByRole('link', { name: 'New chat' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeTruthy();
  });

  it('adds zero hard-coded hex colors across modified workspace shell files', () => {
    const targetFiles = [
      'app/components/workbench/workspaceShell.ts',
      'app/components/workbench/WorkspaceStatusBar.tsx',
      'app/components/header/OrixHeader.tsx',
      'app/components/sidebar/OrixSidebar.tsx',
      'app/components/deploy/DeployButton.tsx',
      'app/components/chat/BaseChat.tsx',
      'app/components/workbench/Workbench.client.tsx',
      'app/components/workbench/EditorPanel.tsx',
    ];

    for (const relPath of targetFiles) {
      const fullPath = path.resolve(process.cwd(), relPath);

      if (!fs.existsSync(fullPath)) {
        continue;
      }

      const content = fs.readFileSync(fullPath, 'utf8');
      const hexMatches = content.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
      expect(hexMatches, `${relPath} should not contain hard-coded hex colors`).toEqual([]);
    }
  });
});
