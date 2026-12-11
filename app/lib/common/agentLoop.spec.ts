import { describe, expect, it } from 'vitest';
import {
  evaluateCompletion,
  extractProjectInfo,
  formatUnmetCompletionNotice,
  getAgentCompletionProblems,
  getAgentLoopInstructions,
  getAgentLoopProgress,
  isServerAgentTool,
  MAX_AGENT_STEPS,
  PER_REQUEST_AGENT_STEPS,
  resolveAgentStepBudgets,
  type AgentPlan,
} from './agentLoop';
import type { AnyMessage } from '~/lib/persistence/messageMigration';

describe('server agent tool execution', () => {
  it('keeps plan and completion results out of client approval and dispatch', () => {
    expect(isServerAgentTool('agent_plan')).toBe(true);
    expect(isServerAgentTool('agent_complete')).toBe(true);

    for (const name of ['project_run_command', 'project_patch_file', 'web_search', 'plugin_example', undefined]) {
      expect(isServerAgentTool(name)).toBe(false);
    }
  });
});

const plan: AgentPlan = {
  goal: 'Change the button',
  steps: ['Inspect', 'Patch', 'Run and check'],
  criteria: [{ id: 'button', description: 'The requested button is present and checks pass.' }],
  requiresPreview: true,
};

const user: AnyMessage = { role: 'user', content: 'Change the button' };

function result(name: string, output: Record<string, unknown>, id = name) {
  return { type: `tool-${name}`, toolCallId: id, state: 'output-available', output };
}

function response(...parts: Record<string, unknown>[]): AnyMessage {
  return { role: 'assistant', parts };
}

const planned = result('agent_plan', { plan });
const edited = result('project_patch_file', { patched: true, changed: true }, 'edit');

const run = result(
  'project_run_command',
  { processId: 'server', purpose: 'run', status: 'running', previewReady: true },
  'run',
);
const test = result(
  'project_run_command',
  { processId: 'check', purpose: 'test', status: 'exited', exitCode: 0, previewReady: true },
  'test',
);

const complete = result('agent_complete', { completed: true });
const verifiedMessages = [user, response(planned, edited, run, test)];

describe('agent build loop', () => {
  it('polls a running install and returns to verification after a successful retry', () => {
    const install = result('project_run_command', { purpose: 'install', status: 'running', processId: 'install-1' });

    const waiting = result(
      'project_run_command',
      {
        purpose: 'run',
        status: 'waiting-for-install',
        installProcessId: 'install-1',
      },
      'waiting',
    );

    const failing = result('project_get_process_output', { purpose: 'run', exitCode: 127, isError: true });

    const done = result('project_get_process_output', {
      purpose: 'install',
      processId: 'install-1',
      status: 'exited',
      exitCode: 0,
    });

    const messages = [user, response(planned, edited, install, waiting)];

    const polling = getAgentLoopProgress(messages, true);
    expect(getAgentLoopInstructions(polling)).toContain('processId "install-1"');
    expect(polling.evidence).not.toContain('waiting');

    const recovery = getAgentLoopProgress([...messages, response(done, failing)], true);
    expect(recovery.installingProcessId).toBeUndefined();
    expect(getAgentLoopInstructions(recovery)).toContain('Recover the failed command');

    const finished = getAgentLoopProgress([...messages, response(done, failing, run, test, complete)], true);
    expect(finished.needsCommandRepair).toBe(false);
    expect(finished.status).toBe('ready');
  });
  it('retains the failed creation path after an invalid attempt to patch it', () => {
    const path = 'src/PomodoroTimer.tsx';
    const failedWrite = result('project_write_file', { isError: true, retryCreatePath: path });
    const invalidPatch = { type: 'tool-project_patch_file', state: 'output-error' };
    const messages = [user, response(planned, failedWrite, invalidPatch)];

    const retry = getAgentLoopProgress(messages, true);
    expect(getAgentLoopInstructions(retry)).toContain(`Create "${path}" with project_write_file`);

    const saved = result('project_write_file', { path, written: true });
    const recovered = getAgentLoopProgress([...messages, response(saved)], true);
    expect(recovered.retryCreatePath).toBeUndefined();
    expect(recovered.needsRepair).toBe(false);
  });

  it('requires a recorded plan, real execution, passing verification and explicit completion', () => {
    const initial = getAgentLoopProgress([user, response({ type: 'text', text: 'I will build it.' })], true);
    expect(initial.status).toBe('pending');
    expect(getAgentCompletionProblems(initial)).toHaveLength(3);

    const verified = getAgentLoopProgress(verifiedMessages, true);
    expect(verified).toMatchObject({ status: 'pending', edited: true, ran: true, tested: true, previewReady: true });
    expect(getAgentCompletionProblems(verified)).toEqual([]);
    expect(getAgentLoopProgress([...verifiedMessages, response(complete)], true).status).toBe('ready');
  });

  it('does not treat a started check or an install as passing verification', () => {
    for (const output of [
      { processId: 'test', purpose: 'test', status: 'running' },
      { processId: 'install', purpose: 'install', status: 'exited', exitCode: 0 },
    ]) {
      const progress = getAgentLoopProgress(
        [user, response(planned, edited, run, result('project_run_command', output), complete)],
        true,
      );
      expect(progress.tested).toBe(false);
      expect(progress.status).toBe('pending');
    }
  });

  it('repairs failed checks and requires a fresh passing result after the repair', () => {
    const failed = result('project_run_command', {
      processId: 'bad',
      purpose: 'test',
      status: 'exited',
      exitCode: 1,
      isError: true,
    });

    const messages = [user, response(planned, edited, run, failed, edited)];
    expect(getAgentLoopProgress(messages, true).tested).toBe(false);
    expect(getAgentLoopProgress([...messages, response(test, complete)], true).status).toBe('ready');
  });

  it('invalidates passing verification and completion after any subsequent change', () => {
    const messages = [...verifiedMessages, response(complete, edited)];
    expect(getAgentLoopProgress(messages, true)).toMatchObject({ tested: false, status: 'pending' });
    expect(getAgentLoopProgress([...messages, response(test, complete)], true).status).toBe('ready');
  });

  it('rejects a check started before an edit even if it finishes afterward', () => {
    const started = result('project_run_command', { processId: 'check', purpose: 'test', status: 'running' });

    const polled = result('project_get_process_output', {
      processId: 'check',
      purpose: 'test',
      status: 'exited',
      exitCode: 0,
    });

    const progress = getAgentLoopProgress([user, response(planned, started, edited, run, polled, complete)], true);
    expect(progress.tested).toBe(false);
    expect(progress.status).toBe('pending');
  });

  it('requires a check after execution and does not complete after stopping the app', () => {
    const nonWebPlan = result('agent_plan', { plan: { ...plan, requiresPreview: false } });
    const earlyTest = { ...test, output: { ...test.output, previewReady: false } };

    const programRun = result('project_run_command', {
      processId: 'program',
      purpose: 'run',
      status: 'exited',
      exitCode: 0,
    });
    expect(
      getAgentLoopProgress([user, response(nonWebPlan, edited, earlyTest, programRun, complete)], true).tested,
    ).toBe(false);
    expect(
      getAgentLoopProgress([user, response(nonWebPlan, edited, programRun, earlyTest, complete)], true).status,
    ).toBe('ready');
    expect(
      getAgentLoopProgress(
        [
          ...verifiedMessages,
          response(complete, result('project_stop_process', { processId: 'server', stopped: true, purpose: 'run' })),
        ],
        true,
      ).status,
    ).toBe('pending');
  });

  it('invalidates a non-web program run after edits', () => {
    const progress = getAgentLoopProgress(
      [
        user,
        response(
          result('agent_plan', { plan: { ...plan, requiresPreview: false } }),
          result('project_run_command', { processId: 'script', purpose: 'run', status: 'exited', exitCode: 0 }),
          edited,
          { ...test, output: { ...test.output, previewReady: false } },
          complete,
        ),
      ],
      true,
    );
    expect(progress.ran).toBe(false);
    expect(progress.status).toBe('pending');
  });

  it('requires preview readiness for a web app and notices a stopped preview', () => {
    const progress = getAgentLoopProgress(
      [
        ...verifiedMessages,
        response(
          complete,
          result('project_get_process_output', {
            processId: 'server',
            purpose: 'run',
            previewReady: false,
            status: 'exited',
            exitCode: 1,
          }),
        ),
      ],
      true,
    );
    expect(progress.previewReady).toBe(false);
    expect(progress.status).toBe('pending');
    expect(getAgentCompletionProblems(progress)).toContain('Confirm a running preview.');
  });

  it('does not force unnecessary edits when a request is already satisfied', () => {
    const progress = getAgentLoopProgress(
      [
        user,
        response(
          planned,
          result('project_read_file', { content: 'requested button already present' }),
          run,
          test,
          complete,
        ),
      ],
      true,
    );
    expect(progress).toMatchObject({ edited: false, status: 'ready' });
  });

  it('no-op patches preserve verification while plan revisions preserve ready status', () => {
    expect(
      getAgentLoopProgress(
        [...verifiedMessages, response(result('project_patch_file', { patched: true, changed: false }), complete)],
        true,
      ).status,
    ).toBe('ready');
    expect(getAgentLoopProgress([...verifiedMessages, response(complete, planned)], true).status).toBe('ready');
  });

  it('excludes failed and unfinished command evidence', () => {
    const progress = getAgentLoopProgress(
      [
        user,
        response(
          result('project_run_command', { processId: 'pending', status: 'running' }, 'pending'),
          result('project_patch_file', { isError: true }, 'failed'),
          result('project_read_file', { content: 'source' }, 'read'),
        ),
      ],
      true,
    );
    expect(progress.evidence).toEqual(['read']);
  });

  it('isolates each follow-up from previous plans, changes and checks', () => {
    expect(
      getAgentLoopProgress(
        [...verifiedMessages, response(complete), { role: 'user', content: 'Move the microphone' }],
        true,
      ),
    ).toMatchObject({ status: 'pending', plan: undefined, tested: false, edited: false, steps: 0, evidence: [] });
  });

  it('keeps informational requests and disabled agent mode outside the build loop', () => {
    expect(getAgentLoopProgress([{ role: 'user', content: 'Explain this component' }], true).status).toBe('inactive');
    expect(getAgentLoopProgress([user], false).status).toBe('inactive');
  });

  it('bounds the task across browser continuation requests and respects denial', () => {
    const messages = [
      user,
      ...Array.from({ length: MAX_AGENT_STEPS }, () =>
        response({ type: 'step-start' }, result('project_read_file', { content: 'source' })),
      ),
    ];
    expect(getAgentLoopProgress(messages, true).status).toBe('limited');

    const denied = getAgentLoopProgress(
      [user, response({ type: 'tool-project_run_command', toolCallId: 'denied', state: 'output-denied' })],
      true,
    );
    expect(denied.status).toBe('blocked');
    expect(getAgentLoopInstructions(denied)).toContain('without claiming success');
  });

  it('rejects completion while project operations are still pending', () => {
    const progress = getAgentLoopProgress(
      [
        ...verifiedMessages,
        response({ type: 'tool-project_patch_file', toolCallId: 'pending', state: 'input-available' }, complete),
      ],
      true,
    );
    expect(progress.status).toBe('pending');
    expect(getAgentCompletionProblems(progress)).toContain('Wait for pending project tool results before completing.');
  });

  it('completes a package.json project with no test script when build passes after last edit and preview is ready', () => {
    const messages: AnyMessage[] = [
      user,
      response(
        planned,
        edited,
        {
          type: 'tool-project_run_command',
          toolCallId: 'build_cmd',
          state: 'output-available',
          input: { command: 'npm run build', purpose: 'run' },
          output: { processId: 'build-1', command: 'npm run build', status: 'exited', exitCode: 0 },
        },
        run,
      ),
    ];

    const progress = getAgentLoopProgress(messages, true);

    const projectInfo = {
      hasPackageJson: true,
      scripts: { dev: 'vite', build: 'vite build' },
      hasTypeScript: true,
      hasRootIndexHtml: true,
    };

    expect(evaluateCompletion(progress, projectInfo)).toEqual({
      complete: true,
      missing: [],
    });
  });

  it('requires re-running the build when an edit occurs after the last passing build', () => {
    const messages: AnyMessage[] = [
      user,
      response(
        planned,
        edited,
        {
          type: 'tool-project_run_command',
          toolCallId: 'build_cmd',
          state: 'output-available',
          input: { command: 'pnpm run build' },
          output: { processId: 'build-1', status: 'exited', exitCode: 0 },
        },
        run,
        result('project_write_file', { path: 'src/App.tsx', written: true, changed: true }, 'edit-2'),
      ),
    ];

    const progress = getAgentLoopProgress(messages, true);

    const evaluation = evaluateCompletion(progress, {
      hasPackageJson: true,
      scripts: { dev: 'vite', build: 'vite build' },
      hasTypeScript: true,
      hasRootIndexHtml: true,
    });

    expect(evaluation.complete).toBe(false);
    expect(evaluation.missing.join(' ').toLowerCase()).toContain('build');
  });

  it('marks a plain static site with root index.html complete even with no running preview and requiresPreview=true', () => {
    /*
     * Plain static HTML sites start their static preview server in post-turn bootstrap after the turn finishes;
     * requiring previewReady during the agent turn would deadlock because no dev server exists yet.
     */
    const staticMessages: AnyMessage[] = [
      user,
      response(
        planned, // requiresPreview: true
        result('project_write_file', { path: 'index.html', written: true, changed: true }, 'write-index'),
      ),
    ];

    const progress = getAgentLoopProgress(staticMessages, true);

    const evaluation = evaluateCompletion(progress, {
      hasPackageJson: false,
      scripts: {},
      hasTypeScript: false,
      hasRootIndexHtml: true,
    });

    expect(evaluation).toEqual({ complete: true, missing: [] });
  });

  it('marks a plain static site incomplete when root index.html is missing', () => {
    const staticMessages: AnyMessage[] = [
      user,
      response(
        planned,
        result('project_write_file', { path: 'styles.css', written: true, changed: true }, 'write-css'),
      ),
    ];

    const progress = getAgentLoopProgress(staticMessages, true);

    const evaluation = evaluateCompletion(progress, {
      hasPackageJson: false,
      scripts: {},
      hasTypeScript: false,
      hasRootIndexHtml: false,
    });

    expect(evaluation.complete).toBe(false);
    expect(evaluation.missing.join(' ').toLowerCase()).toContain('index.html');
  });

  it('extracts projectInfo from initial files plus mid-turn tool writes', () => {
    const projectInfo = extractProjectInfo(
      {
        '/home/project/styles.css': { type: 'file', content: 'body {}' },
      },
      [
        user,
        response(
          result(
            'project_write_file',
            { path: 'index.html', content: '<h1>Static</h1>', written: true, changed: true },
            'w1',
          ),
        ),
      ],
    );

    expect(projectInfo.hasPackageJson).toBe(false);
    expect(projectInfo.hasRootIndexHtml).toBe(true);
  });

  it('does not wipe completed progress or revert ready status when agent_plan is re-called', () => {
    const rePlanned = result('agent_plan', {
      plan: { ...plan, goal: 'Updated plan description' },
    });

    const progress = getAgentLoopProgress([...verifiedMessages, response(complete, rePlanned)], true);
    expect(progress.status).toBe('ready');
    expect(progress.edited).toBe(true);
    expect(progress.ran).toBe(true);
    expect(progress.tested).toBe(true);
    expect(progress.previewReady).toBe(true);
  });

  it('sets per-request cap to 16, raises MAX_AGENT_STEPS to 40, and clamps global cap by turn continuation and token budgets', () => {
    expect(PER_REQUEST_AGENT_STEPS).toBe(16);
    expect(MAX_AGENT_STEPS).toBe(40);

    const boundedByContinuations = resolveAgentStepBudgets({
      agentLoopEnabled: true,
      requestedMaxSteps: 30,
      stepsUsed: 0,
      maxContinuationsPerTurn: 10,
      continuationCount: 0,
      maxTokensPerTurn: 500_000,
      totalTurnTokens: 0,
    });
    expect(boundedByContinuations.perRequestSteps).toBe(10);
    expect(boundedByContinuations.effectiveMaxAgentSteps).toBe(10);

    const exhaustedTokens = resolveAgentStepBudgets({
      agentLoopEnabled: true,
      requestedMaxSteps: 16,
      stepsUsed: 4,
      maxContinuationsPerTurn: 40,
      continuationCount: 2,
      maxTokensPerTurn: 500_000,
      totalTurnTokens: 500_000,
    });
    expect(exhaustedTokens.perRequestSteps).toBe(0);
    expect(exhaustedTokens.remainingGlobalSteps).toBe(0);

    const normal = resolveAgentStepBudgets({
      agentLoopEnabled: true,
      requestedMaxSteps: 32,
      stepsUsed: 0,
      maxContinuationsPerTurn: 40,
      continuationCount: 0,
      maxTokensPerTurn: 500_000,
      totalTurnTokens: 10_000,
    });
    expect(normal.perRequestSteps).toBe(16);
    expect(normal.effectiveMaxAgentSteps).toBe(40);
  });

  it('formats plain-language unmet completion notices including failed build lines', () => {
    const notice = formatUnmetCompletionNotice([
      'The preview never started.',
      'The build failed: TypeError: Cannot read property foo of undefined',
    ]);

    expect(notice).toContain('The preview never started.');
    expect(notice).toContain('The build failed: TypeError: Cannot read property foo of undefined');
  });

  it('encourages completing remaining planned files after an initial setup edit and restricts outcome blocked to hard blockers', () => {
    const progress = getAgentLoopProgress([user, response(planned, edited)], true);

    const instructions = getAgentLoopInstructions(progress, {
      hasPackageJson: true,
      scripts: { dev: 'vite', build: 'vite build' },
      hasTypeScript: true,
      hasRootIndexHtml: true,
    });

    expect(instructions).toContain('Continue implementing all planned files');
    expect(instructions).toContain('ONLY for a hard external blocker');
    expect(instructions).toContain('never use outcome blocked just because a task requires multiple files');
  });
});
