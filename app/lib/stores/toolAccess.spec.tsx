import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrixEmptyState } from '~/components/chat/OrixEmptyState';
import { ToolAccessMenu } from '~/components/chat/ToolAccessMenu';
import { ToolApprovalTray } from '~/components/chat/ToolApprovalTray';
import { useToolAccessStore } from '~/lib/stores/toolAccess';

describe('toolAccess persistence, mode selector UI, and smart approval tray', () => {
  beforeEach(() => {
    window.localStorage.clear();
    useToolAccessStore.getState().setMode('smart');
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  it('renders clear mode options in ToolAccessMenu and exposes it on /studio OrixEmptyState', async () => {
    render(
      <OrixEmptyState
        input=""
        onInputChange={vi.fn()}
        onSendMessage={vi.fn()}
        handleFileUpload={vi.fn()}
        enhancePrompt={vi.fn()}
        importChat={vi.fn()}
      />,
    );

    const trigger = screen.getByRole('button', { name: /Tool access:/i });
    expect(trigger.textContent).toContain('Smart (recommended)');

    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(trigger);

    expect(await screen.findByRole('menuitem', { name: /Smart \(recommended\)/i })).toBeDefined();
    expect(screen.getByRole('menuitem', { name: /Ask every time/i })).toBeDefined();
    expect(screen.getByRole('menuitem', { name: /Full access/i })).toBeDefined();

    fireEvent.click(screen.getByRole('menuitem', { name: /Ask every time/i }));
    expect(window.localStorage.getItem('tool_access_mode')).toBe('ask-for-all');
  });

  it('shows ToolApprovalTray in smart mode only for tools/commands requiring approval', () => {
    useToolAccessStore.getState().setMode('smart');

    const messages = [
      {
        id: 'm1',
        role: 'assistant',
        parts: [
          {
            type: 'tool-project_write_file',
            toolCallId: 'tc_write',
            state: 'input-available',
            input: { path: 'src/App.tsx', content: 'export default function App() { return null; }' },
          },
          {
            type: 'tool-project_run_command',
            toolCallId: 'tc_push',
            state: 'input-available',
            input: { command: 'git push origin main', purpose: 'other' },
          },
        ],
      },
    ];

    render(<ToolApprovalTray messages={messages as never} addToolOutput={vi.fn()} />);

    expect(screen.queryByText('project_write_file')).toBeNull();
    expect(screen.getByText('project_run_command')).toBeDefined();
    expect(screen.getByText(/git push origin main/)).toBeDefined();

    // Ensure ToolAccessMenu also remains valid standalone
    render(<ToolAccessMenu />);
  });

  it('defaults to smart when empty or invalid and restores each valid stored mode across reloads', async () => {
    window.localStorage.clear();
    vi.resetModules();

    let storeModule = await import('~/lib/stores/toolAccess');
    expect(storeModule.useToolAccessStore.getState().mode).toBe('smart');

    window.localStorage.setItem('tool_access_mode', 'totally-invalid');
    vi.resetModules();
    storeModule = await import('~/lib/stores/toolAccess');
    expect(storeModule.useToolAccessStore.getState().mode).toBe('smart');

    for (const mode of ['ask-for-all', 'full-access', 'smart'] as const) {
      storeModule.useToolAccessStore.getState().setMode(mode);
      expect(window.localStorage.getItem('tool_access_mode')).toBe(mode);

      vi.resetModules();
      storeModule = await import('~/lib/stores/toolAccess');
      expect(storeModule.useToolAccessStore.getState().mode).toBe(mode);
    }
  });
});
