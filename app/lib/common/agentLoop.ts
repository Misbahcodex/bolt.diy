import {
  getMessageParts,
  getMessageText,
  getToolCallId,
  getToolInput,
  getToolName,
  getToolOutput,
  getToolState,
  type AnyMessage,
} from '~/lib/persistence/messageMigration';

export const MAX_AGENT_STEPS = 32;

/** These tools execute on the server and must never receive a client approval result. */
export function isServerAgentTool(name: string | undefined): boolean {
  return name === 'agent_plan' || name === 'agent_complete';
}

export interface AgentPlan {
  goal: string;
  steps: string[];
  criteria: Array<{ id: string; description: string }>;
  requiresPreview: boolean;
}

export function isAgentPlan(value: unknown): value is AgentPlan {
  if (!value || typeof value !== 'object') {
    return false;
  }

  const plan = value as Partial<AgentPlan>;

  return (
    typeof plan.goal === 'string' &&
    Array.isArray(plan.steps) &&
    plan.steps.every((step) => typeof step === 'string') &&
    Array.isArray(plan.criteria) &&
    plan.criteria.length > 0 &&
    plan.criteria.every(
      (criterion) => typeof criterion?.id === 'string' && typeof criterion.description === 'string',
    ) &&
    typeof plan.requiresPreview === 'boolean'
  );
}

const CONTINUATION_USER_PROMPT_RE =
  /^(?:\[(?:Model|Provider):[^\]]*\]\s*)*(?:(?:please|can you|could you)\s+)?(?:continue|resume|keep going|proceed|try again|retry|finish(?:\s+(?:the|building|generating|this|it|remaining\b))?)\b/i;

function isContinuationUserMessage(message: AnyMessage): boolean {
  const text = getMessageText(message)
    .replace(/\[(?:Model|Provider):[^\]]*\]/g, '')
    .trim();

  if (!text) {
    return false;
  }

  return (
    text.includes('Continue my previous response') ||
    (CONTINUATION_USER_PROMPT_RE.test(text) &&
      !/\b(?:instead|new app|start over|scratch|another|change\s+(?:to|the))\b/i.test(text))
  );
}

function findActiveBuildUserIndex(messages: AnyMessage[], enabled: boolean): number {
  const latestUserIndex = messages.findLastIndex((message) => message.role === 'user');

  if (latestUserIndex <= 0 || !enabled) {
    return latestUserIndex;
  }

  if (!isContinuationUserMessage(messages[latestUserIndex])) {
    return latestUserIndex;
  }

  for (let idx = latestUserIndex - 1; idx >= 0; idx--) {
    if (messages[idx].role !== 'user') {
      continue;
    }

    const priorSegment = messages.slice(idx, latestUserIndex);
    const hasPriorCompletion = priorSegment.some(
      (msg) =>
        msg.role === 'assistant' &&
        (getMessageParts(msg) ?? []).some(
          (part) =>
            getToolName(part) === 'agent_complete' &&
            getToolState(part) === 'output-available' &&
            (getToolOutput(part) as Record<string, unknown> | undefined)?.completed === true,
        ),
    );

    if (hasPriorCompletion) {
      return latestUserIndex;
    }

    const hasPriorPlanOrWork = priorSegment.some(
      (msg) =>
        msg.role === 'assistant' &&
        (getMessageParts(msg) ?? []).some((part) => {
          const name = getToolName(part);
          return name === 'agent_plan' || Boolean(name?.startsWith('project_'));
        }),
    );

    if (hasPriorPlanOrWork) {
      return idx;
    }
  }

  return latestUserIndex;
}

export function getAgentLoopProgress(messages: AnyMessage[], enabled: boolean) {
  const latestUserIndex = messages.findLastIndex((message) => message.role === 'user');
  const userIndex = findActiveBuildUserIndex(messages, enabled);

  const text =
    latestUserIndex >= 0
      ? getMessageText(messages[latestUserIndex])
          .replace(/\[(?:Model|Provider):[^\]]*\]/g, '')
          .trim()
      : '';
  const informational =
    !isContinuationUserMessage(messages[latestUserIndex] ?? { role: 'user', content: '' }) &&
    /^(?:(?:please|can you|could you)\s+)*(?:explain|tell me|what|where|when|why|how|which|who|find|search|research)\b/i.test(
      text,
    ) &&
    !/\b(?:build|create|implement|make|add|change|edit|fix|update|remove|move|replace|refactor)\b/i.test(text);

  let plan: AgentPlan | undefined;
  let lastEdit = -1;
  let lastFailure = -1;
  let lastCommandFailure = -1;
  let lastPassingTest = -1;
  let lastRun = -1;
  let lastPlan = -1;
  let previewReady = false;
  let denied = false;
  let completedAt = -1;
  let blocked = false;
  let steps = 0;
  let position = 0;

  const evidence: string[] = [];
  const starts = new Map<string, number>();

  let retryCreatePath: string | undefined;
  let installingProcessId: string | undefined;

  let pendingProjectCalls = false;

  for (const message of messages.slice(userIndex + 1)) {
    if (message.role !== 'assistant') {
      continue;
    }

    const parts = getMessageParts(message) ?? [];
    steps +=
      parts.filter((part) => part.type === 'step-start').length || (parts.some((part) => getToolName(part)) ? 1 : 0);

    for (const part of parts) {
      const name = getToolName(part);

      if (!name) {
        continue;
      }

      position++;

      const output = getToolOutput(part) as Record<string, unknown> | undefined;
      const state = getToolState(part);
      denied ||= state === 'output-denied' || output?.denied === true;

      if (
        name.startsWith('project_') &&
        (state === 'input-available' || state === 'input-streaming' || state === 'approval-requested')
      ) {
        pendingProjectCalls = true;
      }

      if (name.startsWith('project_') && state === 'output-error') {
        lastFailure = position;
      }

      if (state !== 'output-available' || !output) {
        continue;
      }

      if (name === 'agent_complete' && output.blocked === true) {
        blocked = true;
      }

      const failed = output.isError === true || (typeof output.exitCode === 'number' && output.exitCode !== 0);
      const commandResult = name === 'project_run_command' || name === 'project_get_process_output';
      const processId = typeof output.processId === 'string' ? output.processId : undefined;
      const input = commandResult ? (getToolInput(part) as Record<string, unknown> | undefined) : undefined;
      const purpose = output.purpose ?? (name === 'project_run_command' ? input?.purpose : undefined);

      if (commandResult && purpose === 'install' && processId) {
        if (output.status === 'running') {
          installingProcessId = processId;
        } else if (processId === installingProcessId && output.status === 'exited') {
          installingProcessId = undefined;
        }
      }

      if (commandResult && output.status === 'waiting-for-install' && typeof output.installProcessId === 'string') {
        installingProcessId = output.installProcessId;
      }

      if (name === 'project_stop_process' && output.stopped === true && processId === installingProcessId) {
        installingProcessId = undefined;
      }

      if (name === 'project_write_file' && failed && typeof output.retryCreatePath === 'string') {
        retryCreatePath = output.retryCreatePath;
      }

      if (!failed && output.path === retryCreatePath && (name === 'project_read_file' || output.written === true)) {
        retryCreatePath = undefined;
      }

      if (commandResult && typeof output.previewReady === 'boolean') {
        previewReady = output.previewReady;
      }

      if (name === 'project_stop_process' && output.stopped === true && output.purpose === 'run') {
        previewReady = false;
      }

      if (failed) {
        if (name.startsWith('project_')) {
          lastFailure = position;
        }

        if (commandResult) {
          lastCommandFailure = position;
        }

        continue;
      }

      if (name === 'agent_plan' && isAgentPlan(output.plan)) {
        plan = output.plan;
        lastPlan = position;
      }

      if (name === 'agent_complete' && output.completed === true) {
        completedAt = position;
      }

      if (['project_write_file', 'project_replace_lines', 'project_patch_file', 'project_delete_path'].includes(name)) {
        if (
          output.changed !== false &&
          (output.written === true || output.patched === true || output.deleted === true)
        ) {
          lastEdit = position;
        }
      }

      if (name === 'project_run_command' && processId) {
        starts.set(processId, position);
      }

      if (commandResult) {
        const startedAt = processId ? starts.get(processId) : undefined;

        if (
          purpose === 'run' &&
          output.status === 'exited' &&
          output.exitCode === 0 &&
          startedAt !== undefined &&
          startedAt > lastEdit
        ) {
          lastRun = position;
        }

        if (
          purpose === 'test' &&
          output.status === 'exited' &&
          output.exitCode === 0 &&
          startedAt !== undefined &&
          startedAt > lastEdit &&
          startedAt > lastFailure &&
          (lastRun > lastEdit || previewReady)
        ) {
          lastPassingTest = position;
        }
      }

      const id = getToolCallId(part);

      if (
        id &&
        name.startsWith('project_') &&
        output.status !== 'waiting-for-install' &&
        (output.status !== 'running' || output.previewReady === true)
      ) {
        evidence.push(id);
      }
    }
  }

  const tested = lastPassingTest > lastEdit && lastPassingTest > lastFailure && lastPassingTest >= 0;
  const active = enabled && userIndex >= 0 && !informational;
  const ran = (lastRun > lastEdit && lastRun >= 0) || previewReady;

  const completed =
    completedAt > lastPlan &&
    completedAt > lastEdit &&
    completedAt > lastFailure &&
    tested &&
    ran &&
    Boolean(plan) &&
    (!plan?.requiresPreview || previewReady) &&
    !pendingProjectCalls;
  const status = !active
    ? 'inactive'
    : denied || blocked
      ? 'blocked'
      : completed
        ? 'ready'
        : steps >= MAX_AGENT_STEPS
          ? 'limited'
          : 'pending';

  return {
    status,
    plan,
    edited: lastEdit >= 0,
    needsRepair: lastFailure > Math.max(lastEdit, lastPassingTest),
    needsCommandRepair: lastCommandFailure > Math.max(lastEdit, lastPassingTest),
    retryCreatePath,
    installingProcessId,
    ran,
    previewReady,
    tested,
    steps,
    evidence,
    pendingProjectCalls,
  };
}

export function getAgentCompletionProblems(progress: ReturnType<typeof getAgentLoopProgress>) {
  const problems: string[] = [];

  if (progress.status === 'inactive') {
    problems.push('There is no active build task.');
  }

  if (progress.pendingProjectCalls) {
    problems.push('Wait for pending project tool results before completing.');
  }

  if (!progress.plan) {
    problems.push('Record a plan with explicit completion criteria using agent_plan.');
  }

  if (!progress.ran) {
    problems.push('Run the app or requested program and inspect the result.');
  }

  if (progress.plan?.requiresPreview && !progress.previewReady) {
    problems.push('Confirm a running preview.');
  }

  if (!progress.tested) {
    problems.push(
      'Run a relevant test/check with purpose test and confirm exit code 0 after the latest edit or failure.',
    );
  }

  return problems;
}

export function getAgentLoopInstructions(progress: ReturnType<typeof getAgentLoopProgress>) {
  if (progress.status === 'inactive') {
    return '';
  }

  if (progress.status === 'blocked') {
    return 'Stop using tools. Explain the blocker or denied operation and list unmet completion criteria without claiming success.';
  }

  if (progress.status === 'limited') {
    return `The ${MAX_AGENT_STEPS}-step task limit was reached. Stop using tools and report actual progress, unmet completion criteria, and checks that did not pass.`;
  }

  if (progress.status === 'ready') {
    return 'The completion gate accepted this task. Summarize the relevant changed files, passing checks, and fulfilled criteria. Do not start unrelated work.';
  }

  const nextAction = progress.installingProcessId
    ? `Poll the dependency install with project_get_process_output and processId ${JSON.stringify(progress.installingProcessId)}. Wait for exit code 0 before starting the app or running checks.`
    : progress.needsCommandRepair && !progress.retryCreatePath
      ? 'Recover the failed command. Use its process output to check whether dependencies finished installing. Retry the dev server or check with project_run_command after the cause is resolved.'
      : progress.needsRepair
        ? progress.retryCreatePath
          ? `Create ${JSON.stringify(progress.retryCreatePath)} with project_write_file. Its earlier write failed validation before saving. Send path and complete valid content with real line breaks. Split long code into smaller complete files if needed. Use a numbered patch only after the file exists.`
          : 'Repair the latest failed project tool action. Use its exact error, reread the file if needed, and retry only after correcting the cause. Do not run or complete yet.'
        : !progress.plan
          ? 'Call ONLY agent_plan in this step to record a short plan and explicit completion criteria. Do not call project_read_file, project_write_file, or other project tools yet; they unlock immediately after agent_plan succeeds.'
          : !progress.edited
            ? 'Use project_write_file to create a file or replace a starter placeholder with complete source. For targeted edits, use project_replace_lines after a numbered read. Implement the requested change before reporting completion.'
          : !progress.ran
            ? 'Run the changed app or program now with project_run_command and purpose="run". Inspect its output.'
            : !progress.tested
              ? 'Run the smallest relevant check now with project_run_command and purpose="test". Prefer an existing project script that checks the changed source. Wait for exit code 0; repair failures before continuing.'
              : progress.plan?.requiresPreview && !progress.previewReady
                ? 'Start or inspect the app preview now. Confirm it is running before completing.'
                : 'Call agent_complete alone and report every recorded criterion by its exact ID. The server attaches evidence from successful project tool calls automatically; do not provide process IDs, command names, or guessed evidence IDs.';

  return `Follow Plan -> edit -> run -> test -> repair. Record a short plan and observable completion criteria with agent_plan. Inspect relevant files, then use targeted patches. Run the app/program with purpose run; use an existing live server for follow-up UI edits. Run the smallest relevant available checks with purpose test and wait for exit code 0. If a check fails, inspect its output, patch the cause, and rerun the check. Any edit after a passing check requires fresh verification. Call agent_complete alone and report each planned criterion by its exact ID; the server attaches evidence from successful project tool calls automatically. A plan or started process alone is not completion. If no automated test script exists, use an available typecheck, lint, focused runtime assertion, or smoke check and explain its limits; do not invent passing tests. If work cannot proceed, report outcome blocked with a concrete reason.
NEXT REQUIRED ACTION: ${nextAction}
Do not send a prose response while this action is pending. Remaining task steps: ${MAX_AGENT_STEPS - progress.steps}. Confirmed: plan=${Boolean(progress.plan)}, edits=${progress.edited}, run=${progress.ran}, passing check after latest changes=${progress.tested}, preview=${progress.previewReady}.
Recorded criteria: ${JSON.stringify(progress.plan?.criteria ?? [])}. Report each criterion by its exact ID; the server attaches successful project tool-call evidence automatically.`;
}
