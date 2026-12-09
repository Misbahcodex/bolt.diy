import { generateText, isStepCount } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { createAgentLoopTools } from './agent-loop';
import type { AgentPlan } from '~/lib/common/agentLoop';
import type { AnyMessage } from '~/lib/persistence/messageMigration';

const plan: AgentPlan = {
  goal: 'Change the button',
  steps: ['Read', 'Patch', 'Run and verify'],
  criteria: [{ id: 'button', description: 'The requested button is present and checks pass.' }],
  requiresPreview: true,
};

const user: AnyMessage = { role: 'user', content: 'Change the button' };

const part = (name: string, output: Record<string, unknown>, id = name) => ({
  type: `tool-${name}`,
  toolCallId: id,
  state: 'output-available',
  output,
});
const verified: AnyMessage[] = [
  user,
  {
    role: 'assistant',
    parts: [
      part('agent_plan', { plan }),
      part('project_patch_file', { patched: true }, 'edit'),
      part(
        'project_run_command',
        { processId: 'server', purpose: 'run', status: 'running', previewReady: true },
        'run',
      ),
      part(
        'project_run_command',
        { processId: 'check', purpose: 'test', status: 'exited', exitCode: 0, previewReady: true },
        'check',
      ),
    ],
  },
];
const completion = {
  outcome: 'complete' as const,
  summary: 'Button updated and checks pass.',
  criteria: [{ id: 'button' }],
};

const executeOptions = { toolCallId: 'complete', messages: [], context: {} };

describe('agent plan and completion tools', () => {
  it('requires the plan tool first via toolChoice without hiding other tools and enforces preview criteria for starter builds', async () => {
    const loop = createAgentLoopTools([user], true, true, ['project_read_file', 'project_run_command']);
    const next = loop.prepareStep({ steps: [] });
    expect(next.toolChoice).toEqual({ type: 'tool', toolName: 'agent_plan' });
    expect((next as { activeTools?: unknown }).activeTools).toBeUndefined();
    expect(next.messages?.at(-1)).toMatchObject({
      role: 'user',
      content: [{ type: 'text', text: expect.stringContaining('agent_plan') }],
    });
    expect(await loop.tools.agent_plan.execute!({ ...plan, requiresPreview: false }, executeOptions)).toMatchObject({
      plan: { requiresPreview: true },
    });
  });

  it('keeps the full tool list constant before edits and withholds completion until run and test evidence exist', () => {
    const loop = createAgentLoopTools(
      [user, { role: 'assistant', parts: [part('agent_plan', { plan })] }],
      true,
      true,
      ['project_read_file', 'project_run_command'],
    );

    const next = loop.prepareStep({ steps: [] });
    expect(next.toolChoice).toBe('required');
    expect((next as { activeTools?: unknown }).activeTools).toBeUndefined();
    expect(next.messages?.at(-1)).toMatchObject({
      role: 'user',
      content: [{ type: 'text', text: expect.stringContaining('project_write_file') }],
    });
  });

  it('keeps commands available after exit 127 and places recovery guidance in the trailing user message', () => {
    const loop = createAgentLoopTools(
      [
        user,
        {
          role: 'assistant',
          parts: [
            part('agent_plan', { plan }),
            part('project_replace_lines', { patched: true }),
            part('project_get_process_output', {
              command: 'npm run dev',
              purpose: 'run',
              exitCode: 127,
              isError: true,
            }),
            { type: 'tool-project_replace_lines', state: 'output-error' },
          ],
        },
      ],
      true,
      true,
      ['project_read_file', 'project_run_command', 'project_get_process_output'],
    );

    const next = loop.prepareStep({ steps: [], initialInstructions: 'Base instructions.' });
    expect((next as { activeTools?: unknown }).activeTools).toBeUndefined();
    expect((next as { instructions?: unknown }).instructions).toBeUndefined();
    expect(next.messages?.at(-1)).toMatchObject({
      role: 'user',
      content: [{ type: 'text', text: expect.stringContaining('Recover the failed command') }],
    });
  });

  it('rejects completion without actual run and test evidence', async () => {
    const loop = createAgentLoopTools(
      [
        user,
        {
          role: 'assistant',
          parts: [part('agent_plan', { plan }), part('project_patch_file', { patched: true }, 'edit')],
        },
      ],
      true,
      true,
    );
    expect(await loop.tools.agent_complete.execute!(completion, executeOptions)).toMatchObject({
      isError: true,
      completed: false,
      error: expect.stringContaining('purpose test'),
    });
  });

  it('requires every planned criterion and attaches successful tool-call evidence automatically', async () => {
    const loop = createAgentLoopTools(verified, true, true);

    for (const criteria of [[], [{ id: 'invented' }], [{ id: 'button' }, { id: 'button' }]]) {
      expect(await loop.tools.agent_complete.execute!({ ...completion, criteria }, executeOptions)).toMatchObject({
        isError: true,
        completed: false,
        error: expect.stringContaining('criterion'),
        availableEvidence: expect.arrayContaining(['edit', 'run', 'check']),
        plannedCriteria: ['button'],
      });
    }

    const completed = await loop.tools.agent_complete.execute!(
      {
        ...completion,
        criteria: [{ id: 'button', evidence: ['server-123', 'npm run build'] }],
      },
      executeOptions,
    );

    expect(completed).toMatchObject({
      completed: true,
      criteria: [{ id: 'button', evidence: ['edit', 'run', 'check'] }],
    });
  });

  it('supports a concrete blocked outcome without claiming success', async () => {
    const loop = createAgentLoopTools([user], true, true);

    const output = await loop.tools.agent_complete.execute!(
      { outcome: 'blocked', summary: 'Dependency registry is unavailable.', criteria: [] },
      executeOptions,
    );
    expect(output).toMatchObject({ completed: false, blocked: true });

    const blockedStep = loop.prepareStep({
      steps: [
        {
          toolCalls: [{ toolName: 'agent_complete', toolCallId: 'complete', input: {} }],
          toolResults: [{ toolCallId: 'complete', output }],
        },
      ],
    });
    expect(blockedStep.toolChoice).toBe('none');
    expect((blockedStep as { activeTools?: unknown }).activeTools).toBeUndefined();
    expect(blockedStep.messages?.at(-1)).toMatchObject({
      role: 'user',
      content: [{ type: 'text', text: expect.stringContaining('Stop using tools') }],
    });
  });

  it('sees a server-executed plan in the next SDK step of the same request', async () => {
    const loop = createAgentLoopTools([user], true, true);
    const output = await loop.tools.agent_plan.execute!(plan, executeOptions);

    const plannedStep = loop.prepareStep({
      steps: [
        {
          toolCalls: [{ toolName: 'agent_plan', toolCallId: 'plan', input: plan }],
          toolResults: [{ toolCallId: 'plan', output }],
        },
      ],
    });
    expect(plannedStep.toolChoice).toBe('required');
    expect((plannedStep as { activeTools?: unknown }).activeTools).toBeUndefined();
    expect(plannedStep.messages?.at(-1)).toMatchObject({
      role: 'user',
      content: [{ type: 'text', text: expect.stringContaining('project_write_file') }],
    });
  });

  it('allows a final answer after successful completion within the real SDK loop', async () => {
    let call = 0;

    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        const completing = call++ === 0;
        return {
          content: completing
            ? [
                {
                  type: 'tool-call' as const,
                  toolCallId: 'complete',
                  toolName: 'agent_complete',
                  input: JSON.stringify(completion),
                },
              ]
            : [{ type: 'text' as const, text: 'Updated the button. Checks passed.' }],
          finishReason: {
            unified: completing ? ('tool-calls' as const) : ('stop' as const),
            raw: completing ? 'tool_calls' : 'stop',
          },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1, reasoning: 0, text: 1 },
          },
          warnings: [],
        };
      },
    });

    const loop = createAgentLoopTools(verified, true, true);

    const result = await generateText({
      model,
      prompt: 'Finish the verified change.',
      system: 'Base project instructions.',
      tools: loop.tools,
      prepareStep: loop.prepareStep,
      stopWhen: isStepCount(4),
    });
    expect(result.text).toBe('Updated the button. Checks passed.');
    expect(model.doGenerateCalls.map((call) => call.toolChoice)).toEqual([{ type: 'required' }, { type: 'none' }]);
    expect(result.steps[0].toolResults[0].output).toMatchObject({ completed: true });
    expect(result.steps).toHaveLength(2);
    expect(model.doGenerateCalls[1].prompt[0]).toEqual({
      role: 'system',
      content: 'Base project instructions.',
    });
    expect(model.doGenerateCalls[1].prompt.at(-1)).toMatchObject({
      role: 'user',
      content: [{ type: 'text', text: expect.stringContaining('completion gate accepted') }],
    });
  });

  it('keeps agent_plan in the constant tool list and guards repeat calls unless allowReplan is enabled', async () => {
    const plannedMessages: AnyMessage[] = [user, { role: 'assistant', parts: [part('agent_plan', { plan })] }];

    const defaultLoop = createAgentLoopTools(plannedMessages, true, true, ['project_read_file', 'project_run_command']);
    expect((defaultLoop.prepareStep({ steps: [] }) as { activeTools?: unknown }).activeTools).toBeUndefined();
    expect(await defaultLoop.tools.agent_plan.execute!(plan, executeOptions)).toEqual({
      ok: false,
      message: 'Plan already recorded; continue with project tools.',
    });

    const replanLoop = createAgentLoopTools(plannedMessages, true, true, ['project_read_file', 'project_run_command'], {
      allowReplan: true,
    });
    expect((replanLoop.prepareStep({ steps: [] }) as { activeTools?: unknown }).activeTools).toBeUndefined();
    expect(await replanLoop.tools.agent_plan.execute!({ ...plan, goal: 'Updated goal' }, executeOptions)).toMatchObject(
      {
        plan: { goal: 'Updated goal' },
      },
    );
  });

  it('allows agent_complete on package.json build+preview without a test script, and on static index.html without previewReady', async () => {
    const buildAppMessages: AnyMessage[] = [
      user,
      {
        role: 'assistant',
        parts: [
          part('agent_plan', { plan }),
          part('project_write_file', { path: 'src/App.tsx', written: true, changed: true }, 'edit'),
          part('project_run_command', { command: 'npm run build', status: 'exited', exitCode: 0 }, 'build'),
          part(
            'project_run_command',
            { processId: 'dev', purpose: 'run', status: 'running', previewReady: true },
            'run',
          ),
        ],
      },
    ];

    const buildLoop = createAgentLoopTools(buildAppMessages, true, true, ['project_read_file', 'project_run_command'], {
      projectInfo: {
        hasPackageJson: true,
        scripts: { dev: 'vite', build: 'vite build' },
        hasTypeScript: true,
        hasRootIndexHtml: true,
      },
    });

    const buildCompleted = await buildLoop.tools.agent_complete.execute!(completion, executeOptions);
    expect(buildCompleted).toMatchObject({ completed: true });

    const staticMessages: AnyMessage[] = [
      user,
      {
        role: 'assistant',
        parts: [
          part('agent_plan', { plan }), // requiresPreview: true must not block static HTML completion
          part('project_write_file', { path: 'index.html', written: true, changed: true }, 'edit-html'),
        ],
      },
    ];
    const staticLoop = createAgentLoopTools(staticMessages, true, true, ['project_read_file', 'project_write_file'], {
      projectInfo: {
        hasPackageJson: false,
        scripts: {},
        hasTypeScript: false,
        hasRootIndexHtml: true,
      },
    });

    const staticCompleted = await staticLoop.tools.agent_complete.execute!(completion, executeOptions);
    expect(staticCompleted).toMatchObject({ completed: true });
  });

  it('uses toolChoice auto with trailing agent_plan instruction when thinkingEnabled is true and keeps skip-plan safety', async () => {
    const loop = createAgentLoopTools([user], true, true, ['project_read_file', 'project_write_file'], {
      thinkingEnabled: true,
    });

    const step1 = loop.prepareStep({ steps: [] });
    expect(step1.toolChoice).toBe('auto');
    expect(step1.messages?.at(-1)).toMatchObject({
      role: 'user',
      content: [{ type: 'text', text: expect.stringContaining('Call agent_plan first') }],
    });

    const plannedLoop = createAgentLoopTools(
      [user, { role: 'assistant', parts: [part('agent_plan', { plan })] }],
      true,
      true,
      ['project_write_file'],
      { thinkingEnabled: true },
    );

    const step2 = plannedLoop.prepareStep({ steps: [] });
    expect(step2.toolChoice).toBe('auto');

    const readyMessages: AnyMessage[] = [
      user,
      {
        role: 'assistant',
        parts: [
          part('agent_plan', { plan }),
          part('project_patch_file', { patched: true }, 'edit'),
          part(
            'project_run_command',
            { processId: 'server', purpose: 'run', status: 'running', previewReady: true },
            'run',
          ),
          part(
            'project_run_command',
            { processId: 'check', purpose: 'test', status: 'exited', exitCode: 0, previewReady: true },
            'check',
          ),
          part('agent_complete', { completed: true }),
        ],
      },
    ];
    const readyLoop = createAgentLoopTools(readyMessages, true, true, ['project_write_file'], {
      thinkingEnabled: true,
    });
    expect(readyLoop.prepareStep({ steps: [] }).toolChoice).toBe('none');

    const forcedStopLoop = createAgentLoopTools([user], true, true, ['project_write_file'], {
      thinkingEnabled: true,
      forceStop: true,
    });
    expect(forcedStopLoop.prepareStep({ steps: [] }).toolChoice).toBe('none');

    // If the model skips agent_plan under auto toolChoice and calls agent_complete, the gate still rejects it.
    const skippedPlanLoop = createAgentLoopTools(
      [
        user,
        {
          role: 'assistant',
          parts: [part('project_write_file', { path: 'index.html', written: true, changed: true })],
        },
      ],
      true,
      false,
      ['project_write_file'],
      {
        thinkingEnabled: true,
        projectInfo: { hasPackageJson: false, scripts: {}, hasTypeScript: false, hasRootIndexHtml: true },
      },
    );
    expect(await skippedPlanLoop.tools.agent_complete.execute!(completion, executeOptions)).toMatchObject({
      completed: false,
      error: expect.stringContaining('agent_plan'),
    });
  });
});
