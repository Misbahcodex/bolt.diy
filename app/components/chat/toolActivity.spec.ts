import type { UIMessage } from 'ai';
import { describe, expect, it } from 'vitest';
import {
  decideTurnContinuation,
  getToolDisplayError,
  getToolDisplayState,
  MAX_NUDGES_PER_TURN,
  shouldContinueAfterToolResults,
} from './toolActivity';

describe('tool activity status', () => {
  it('shows application errors as failures even when the SDK says output-available', () => {
    const part = {
      type: 'tool-project_run_command',
      state: 'output-available',
      output: { isError: true, error: 'ENOENT' },
    };
    expect(getToolDisplayState(part)).toBe('output-error');
    expect(getToolDisplayError(part)).toBe('ENOENT');
  });

  it('distinguishes a started server from a completed command', () => {
    const part = { type: 'tool-project_run_command', state: 'output-available', output: { status: 'running' } };
    expect(getToolDisplayState(part)).toBe('process-running');
    expect(getToolDisplayState({ ...part, output: { status: 'exited', exitCode: 0 } })).toBe('output-available');
  });

  it('also recognizes failed exits in saved results without an isError field', () => {
    const part = {
      type: 'tool-project_get_process_output',
      state: 'output-available',
      output: { status: 'exited', exitCode: 1 },
    };
    expect(getToolDisplayState(part)).toBe('output-error');
    expect(getToolDisplayError(part)).toBe('Command exited with code 1.');
  });

  it('shows a blocked task as unresolved with its concrete reason', () => {
    const part = {
      type: 'tool-agent_complete',
      state: 'output-available',
      output: { completed: false, blocked: true, reason: 'Registry unavailable.' },
    };
    expect(getToolDisplayState(part)).toBe('output-error');
    expect(getToolDisplayError(part)).toBe('Registry unavailable.');
  });
});

describe('tool result continuation', () => {
  const invalid: UIMessage['parts'][number] = {
    type: 'dynamic-tool',
    toolName: 'project_read_file',
    toolCallId: 'invalid',
    state: 'output-error',
    input: {},
    errorText: 'Missing path.',
  };
  const completed: UIMessage['parts'][number] = {
    type: 'tool-project_list_paths',
    toolCallId: 'completed',
    state: 'output-available',
    input: {},
    output: { entries: [] },
  };
  const shouldContinue = (parts: UIMessage['parts']) =>
    shouldContinueAfterToolResults({ messages: [{ role: 'assistant', id: 'reply', parts }] });

  it('does not restart a request after the server stops on an invalid call', () => {
    expect(shouldContinue([completed, { type: 'step-start' }, invalid])).toBe(false);
  });

  it('continues after the browser supplies a result for a valid call in the same step', () => {
    expect(shouldContinue([invalid, completed])).toBe(true);
  });
});

describe('decideTurnContinuation', () => {
  const proseEndingMessages: UIMessage[] = [
    { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Build a dashboard' }] },
    {
      id: 'a1',
      role: 'assistant',
      parts: [
        { type: 'step-start' },
        {
          type: 'tool-agent_plan',
          toolCallId: 'p1',
          state: 'output-available',
          input: {},
          output: {
            plan: {
              goal: 'Build',
              steps: ['Write'],
              criteria: [{ id: 'c1', description: 'Built' }],
              requiresPreview: true,
            },
          },
        },
        {
          type: 'tool-project_write_file',
          toolCallId: 'w1',
          state: 'output-available',
          input: { path: 'src/App.tsx', content: 'export default 1;' },
          output: { written: true, changed: true },
        },
        { type: 'step-start' },
        { type: 'text', text: 'Done!' },
      ],
    },
  ];

  const baseProjectInfo = {
    hasPackageJson: true,
    scripts: { dev: 'vite', build: 'vite build' },
    hasTypeScript: true,
    hasRootIndexHtml: true,
  };

  it('nudges on prose ending with unmet criteria up to 3 times and stops on the 4th attempt', () => {
    expect(MAX_NUDGES_PER_TURN).toBe(3);

    for (const nudgeCount of [0, 1, 2]) {
      const decision = decideTurnContinuation({
        messages: proseEndingMessages,
        chatMode: 'build',
        agentMode: true,
        projectInfo: baseProjectInfo,
        nudgeCount,
        aborted: false,
        endedWithError: false,
        endedWithBudgetExceeded: false,
      });
      expect(decision.action).toBe('nudge');

      if (decision.action === 'nudge') {
        expect(decision.missing.length).toBeGreaterThan(0);
      }
    }

    const fourth = decideTurnContinuation({
      messages: proseEndingMessages,
      chatMode: 'build',
      agentMode: true,
      projectInfo: baseProjectInfo,
      nudgeCount: 3,
      aborted: false,
      endedWithError: false,
      endedWithBudgetExceeded: false,
    });
    expect(fourth).toMatchObject({ action: 'stop' });
  });

  it('never nudges after Stop/abort, error, or budget_exceeded', () => {
    for (const flags of [
      { aborted: true, endedWithError: false, endedWithBudgetExceeded: false },
      { aborted: false, endedWithError: true, endedWithBudgetExceeded: false },
      { aborted: false, endedWithError: false, endedWithBudgetExceeded: true },
    ]) {
      const decision = decideTurnContinuation({
        messages: proseEndingMessages,
        chatMode: 'build',
        agentMode: true,
        projectInfo: baseProjectInfo,
        nudgeCount: 0,
        ...flags,
      });
      expect(decision.action).toBe('stop');
    }
  });
});
