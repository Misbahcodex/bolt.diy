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
import { isProcessRunningStatus } from '~/lib/runtime/projectMcp.shared';
import { WORK_DIR } from '~/utils/constants';

export const MAX_AGENT_STEPS = 40;
export const PER_REQUEST_AGENT_STEPS = 16;
export const MAX_NUDGES_PER_TURN = 3;

export type VerificationCheckKind = 'test' | 'build' | 'typecheck';

export interface ProjectInfo {
  hasPackageJson: boolean;
  scripts?: Record<string, string> | string[];
  hasTypeScript: boolean;
  hasRootIndexHtml: boolean;
}

export interface CompletionEvaluation {
  complete: boolean;
  missing: string[];
}

export function resolveAgentStepBudgets(params: {
  agentLoopEnabled: boolean;
  requestedMaxSteps?: number;
  stepsUsed: number;
  maxContinuationsPerTurn?: number;
  continuationCount?: number;
  maxTokensPerTurn?: number;
  totalTurnTokens?: number;
}): {
  effectiveMaxAgentSteps: number;
  remainingGlobalSteps: number;
  perRequestSteps: number;
  tokenBudgetExhausted: boolean;
} {
  const effectiveMaxAgentSteps =
    params.maxContinuationsPerTurn !== undefined
      ? Math.min(MAX_AGENT_STEPS, Math.max(0, params.maxContinuationsPerTurn))
      : MAX_AGENT_STEPS;

  const tokenBudgetExhausted =
    params.maxTokensPerTurn !== undefined &&
    params.totalTurnTokens !== undefined &&
    params.totalTurnTokens >= params.maxTokensPerTurn;

  const continuationRoom =
    params.maxContinuationsPerTurn !== undefined
      ? Math.max(0, params.maxContinuationsPerTurn - (params.continuationCount ?? 0) + 1)
      : effectiveMaxAgentSteps;

  const remainingGlobalSteps = tokenBudgetExhausted
    ? 0
    : Math.max(0, Math.min(effectiveMaxAgentSteps - params.stepsUsed, continuationRoom));

  if (!params.agentLoopEnabled) {
    return {
      effectiveMaxAgentSteps,
      remainingGlobalSteps,
      perRequestSteps: params.requestedMaxSteps ?? 1,
      tokenBudgetExhausted,
    };
  }

  const perRequestSteps =
    remainingGlobalSteps <= 0
      ? 0
      : Math.min(params.requestedMaxSteps ?? PER_REQUEST_AGENT_STEPS, PER_REQUEST_AGENT_STEPS, remainingGlobalSteps);

  return {
    effectiveMaxAgentSteps,
    remainingGlobalSteps,
    perRequestSteps,
    tokenBudgetExhausted,
  };
}

function normalizeProjectRelativePath(rawPath: string): string {
  const withoutWorkDir = rawPath.startsWith(`${WORK_DIR}/`) ? rawPath.slice(WORK_DIR.length + 1) : rawPath;
  return withoutWorkDir.replace(/^\.\/+/, '').replace(/^\/+/, '');
}

function hasScript(projectInfo: ProjectInfo, scriptName: string): boolean {
  const { scripts } = projectInfo;

  if (!scripts) {
    return false;
  }

  if (Array.isArray(scripts)) {
    return scripts.includes(scriptName);
  }

  return typeof scripts[scriptName] === 'string' && scripts[scriptName].trim().length > 0;
}

export function getRequiredProjectCheck(projectInfo: ProjectInfo): VerificationCheckKind | 'none' {
  if (!projectInfo.hasPackageJson) {
    return 'none';
  }

  if (hasScript(projectInfo, 'test')) {
    return 'test';
  }

  if (hasScript(projectInfo, 'build')) {
    return 'build';
  }

  if (projectInfo.hasTypeScript) {
    return 'typecheck';
  }

  return 'none';
}

export function classifyCheckCommand(command?: string): VerificationCheckKind[] {
  if (!command || typeof command !== 'string') {
    return [];
  }

  const matched = new Set<VerificationCheckKind>();

  const segments = command
    .split(/&&|\|\||;|\||\r?\n/)
    .map((part) => part.trim())
    .filter(Boolean);

  for (let segment of segments) {
    // Strip leading cd / env prefix inside chained commands so e.g. "cd app && npm run build" or "CI=true pnpm test" matches.
    segment = segment.replace(/^(?:[A-Z_][A-Z0-9_]*=\S+\s+)+/, '');

    if (/^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test(?::\S+)?(?:\s|$)/i.test(segment)) {
      matched.add('test');
      continue;
    }

    if (/^(?:npx\s+)?(?:vitest|jest|playwright\s+test|node\s+--test)(?:\s|$)/i.test(segment)) {
      matched.add('test');
      continue;
    }

    if (/^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?build(?::\S+)?(?:\s|$)/i.test(segment)) {
      matched.add('build');
      continue;
    }

    if (/^(?:npx\s+)?(?:vite|next|astro|nuxt|remix|svelte-kit)\s+build(?:\s|$)/i.test(segment)) {
      matched.add('build');
      continue;
    }

    if (
      /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:typecheck|check-types|tsc)(?:\s|$)/i.test(segment) ||
      /^(?:npx\s+)?(?:tsc|vue-tsc)(?:\s+.*)?--noEmit(?:\s|$)/i.test(segment)
    ) {
      matched.add('typecheck');
    }
  }

  return Array.from(matched);
}

function formatFailureLastLines(output?: unknown, errorText?: unknown, maxLines = 3): string | undefined {
  const raw =
    typeof errorText === 'string' && errorText.trim()
      ? errorText
      : typeof output === 'string' && output.trim()
        ? output
        : undefined;

  if (!raw) {
    return undefined;
  }

  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    return undefined;
  }

  return lines.slice(-maxLines).join(' | ');
}

export function extractProjectInfo(
  files?: Record<string, { type?: string; content?: string } | undefined>,
  messages: AnyMessage[] = [],
): ProjectInfo {
  const virtualFiles = new Map<string, string>();

  if (files) {
    for (const [rawPath, entry] of Object.entries(files)) {
      if (entry && entry.type && entry.type !== 'file') {
        continue;
      }

      const relativePath = normalizeProjectRelativePath(rawPath);

      if (!relativePath || relativePath.split('/').some((seg) => seg === 'node_modules' || seg === '.git')) {
        continue;
      }

      virtualFiles.set(relativePath, typeof entry?.content === 'string' ? entry.content : '');
    }
  }

  // Apply completed file edits from the message history so mid-stream writes (e.g. index.html or package.json) count immediately.
  for (const message of messages) {
    if (message.role !== 'assistant') {
      continue;
    }

    for (const part of getMessageParts(message) ?? []) {
      const name = getToolName(part);
      const state = getToolState(part);
      const output = getToolOutput(part) as Record<string, unknown> | undefined;

      if (state !== 'output-available' || !output || output.isError === true) {
        continue;
      }

      const input = getToolInput(part) as Record<string, unknown> | undefined;

      const rawPath =
        (typeof output.path === 'string' ? output.path : undefined) ??
        (typeof input?.path === 'string' ? input.path : undefined);

      if (!rawPath) {
        continue;
      }

      const relativePath = normalizeProjectRelativePath(rawPath);

      if (!relativePath) {
        continue;
      }

      if (name === 'project_delete_path' && output.deleted === true) {
        virtualFiles.delete(relativePath);
      } else if (name === 'project_write_file' && output.written === true) {
        const content =
          (typeof input?.content === 'string' ? input.content : undefined) ??
          (typeof output.content === 'string' ? output.content : '') ??
          '';
        virtualFiles.set(relativePath, content);
      } else if (
        (name === 'project_replace_lines' || name === 'project_patch_file') &&
        output.patched === true &&
        !virtualFiles.has(relativePath)
      ) {
        virtualFiles.set(relativePath, typeof output.content === 'string' ? output.content : '');
      }
    }
  }

  const packageJsonRaw = virtualFiles.get('package.json');
  const hasPackageJson = packageJsonRaw !== undefined;

  let scripts: Record<string, string> = {};
  let hasTsDependency = false;

  if (typeof packageJsonRaw === 'string' && packageJsonRaw.trim()) {
    try {
      const parsed = JSON.parse(packageJsonRaw) as {
        scripts?: Record<string, unknown>;
        dependencies?: Record<string, unknown>;
        devDependencies?: Record<string, unknown>;
      };

      if (parsed.scripts && typeof parsed.scripts === 'object') {
        scripts = Object.fromEntries(
          Object.entries(parsed.scripts).filter(([, value]) => typeof value === 'string'),
        ) as Record<string, string>;
      }

      hasTsDependency = Boolean(parsed.dependencies?.typescript || parsed.devDependencies?.typescript);
    } catch {
      // Ignore malformed package.json during partial edits.
    }
  }

  let hasTypeScript = hasTsDependency || virtualFiles.has('tsconfig.json');

  if (!hasTypeScript) {
    for (const filePath of virtualFiles.keys()) {
      if (filePath.endsWith('.ts') || filePath.endsWith('.tsx') || /^tsconfig.*\.json$/.test(filePath)) {
        hasTypeScript = true;
        break;
      }
    }
  }

  return {
    hasPackageJson,
    scripts,
    hasTypeScript,
    hasRootIndexHtml: virtualFiles.has('index.html'),
  };
}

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

export function didLastStepEndOnProse(messages: AnyMessage[]): boolean {
  const last = messages.at(-1);

  if (!last || last.role !== 'assistant') {
    return false;
  }

  const parts = getMessageParts(last) ?? [];
  const lastStepStart = parts.findLastIndex((part) => part.type === 'step-start');
  const lastStepParts = parts.slice(lastStepStart + 1);

  if (lastStepParts.length === 0) {
    return false;
  }

  const hasText = lastStepParts.some(
    (part) =>
      part.type === 'text' &&
      typeof (part as { text?: unknown }).text === 'string' &&
      (part as { text: string }).text.trim().length > 0,
  );

  if (!hasText) {
    return false;
  }

  const hasBlockingTool = lastStepParts.some((part) => {
    const name = getToolName(part);

    if (!name) {
      return false;
    }

    const state = getToolState(part);

    return (
      state === 'input-streaming' ||
      state === 'input-available' ||
      state === 'approval-requested' ||
      state === 'output-error' ||
      state === 'output-denied'
    );
  });

  return !hasBlockingTool;
}

export function countProseStepsInCurrentTurn(messages: AnyMessage[], enabled = true): number {
  const userIndex = findActiveBuildUserIndex(messages, enabled);

  if (userIndex < 0) {
    return 0;
  }

  let proseSteps = 0;

  for (const message of messages.slice(userIndex + 1)) {
    if (message.role !== 'assistant') {
      continue;
    }

    const parts = getMessageParts(message) ?? [];

    let currentStepHasText = false;
    let currentStepHasClientTool = false;

    const flushStep = () => {
      if (currentStepHasText && !currentStepHasClientTool) {
        proseSteps += 1;
      }

      currentStepHasText = false;
      currentStepHasClientTool = false;
    };

    for (const part of parts) {
      if (part.type === 'step-start') {
        flushStep();
        continue;
      }

      if (part.type === 'text' && typeof (part as { text?: unknown }).text === 'string') {
        if (((part as { text: string }).text ?? '').trim().length > 0) {
          currentStepHasText = true;
        }

        continue;
      }

      const name = getToolName(part);

      if (name && !isServerAgentTool(name)) {
        currentStepHasClientTool = true;
      }
    }

    flushStep();
  }

  return proseSteps;
}

export interface AgentLoopProgressOptions {
  maxSteps?: number;
  projectInfo?: ProjectInfo;
}

export interface AgentLoopProgress {
  status: 'inactive' | 'blocked' | 'ready' | 'limited' | 'pending';
  plan: AgentPlan | undefined;
  edited: boolean;
  needsRepair: boolean;
  needsCommandRepair: boolean;
  retryCreatePath: string | undefined;
  installingProcessId: string | undefined;
  ran: boolean;
  previewReady: boolean;
  tested: boolean;
  steps: number;
  maxSteps: number;
  evidence: string[];
  pendingProjectCalls: boolean;
  denied: boolean;
  blocked: boolean;
  lastEditPosition: number;
  lastFailurePosition: number;
  checks: Record<VerificationCheckKind, number>;
  everPassed: Record<VerificationCheckKind, number>;
  lastFailureSummary:
    | {
        kind?: VerificationCheckKind;
        command?: string;
        summary: string;
      }
    | undefined;
}

export function getAgentLoopProgress(
  messages: AnyMessage[],
  enabled: boolean,
  options?: AgentLoopProgressOptions,
): AgentLoopProgress {
  const maxSteps = options?.maxSteps ?? MAX_AGENT_STEPS;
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
  let previewReady = false;
  let denied = false;
  let completedAt = -1;
  let blocked = false;
  let steps = 0;
  let position = 0;

  const checks: Record<VerificationCheckKind, number> = {
    test: -1,
    build: -1,
    typecheck: -1,
  };
  const everPassed: Record<VerificationCheckKind, number> = {
    test: -1,
    build: -1,
    typecheck: -1,
  };

  let lastFailureSummary:
    | {
        kind?: VerificationCheckKind;
        command?: string;
        summary: string;
      }
    | undefined;

  const evidence: string[] = [];
  const starts = new Map<string, number>();
  const commandsByProcessId = new Map<string, string>();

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

        const errText = formatFailureLastLines(undefined, (part as { errorText?: unknown }).errorText);

        if (errText) {
          lastFailureSummary = { summary: errText };
        }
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

      const rawCommand =
        (typeof output.command === 'string' ? output.command : undefined) ??
        (typeof input?.command === 'string' ? input.command : undefined);

      if (name === 'project_run_command' && processId) {
        starts.set(processId, position);

        if (rawCommand) {
          commandsByProcessId.set(processId, rawCommand);
        }
      }

      const command = rawCommand ?? (processId ? commandsByProcessId.get(processId) : undefined);

      if (commandResult && purpose === 'install' && processId) {
        if (isProcessRunningStatus(output.status)) {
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

          const failedKinds = classifyCheckCommand(command);
          const lastLines = formatFailureLastLines(output.output, output.error);
          lastFailureSummary = {
            kind: failedKinds[0] ?? (purpose === 'test' ? 'test' : undefined),
            command,
            summary:
              lastLines ??
              (typeof output.exitCode === 'number'
                ? `Command exited with code ${output.exitCode}.`
                : 'Command failed.'),
          };
        } else if (name.startsWith('project_')) {
          const lastLines = formatFailureLastLines(output.output, output.error);

          if (lastLines) {
            lastFailureSummary = { summary: lastLines };
          }
        }

        continue;
      }

      // Re-calling agent_plan updates plan metadata without wiping completed edits, checks, or ready status.
      if (name === 'agent_plan' && isAgentPlan(output.plan)) {
        plan = output.plan;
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

      if (commandResult) {
        const startedAt = (processId ? starts.get(processId) : undefined) ?? position;

        if (purpose === 'run' && output.status === 'exited' && output.exitCode === 0 && startedAt > lastEdit) {
          lastRun = position;
        }

        if (output.status === 'exited' && output.exitCode === 0) {
          const matchedKinds = classifyCheckCommand(command);

          for (const kind of matchedKinds) {
            everPassed[kind] = position;

            if (startedAt > lastEdit && startedAt > lastFailure) {
              checks[kind] = position;
            }
          }

          if (purpose === 'test' && matchedKinds.length === 0) {
            everPassed.test = position;

            if (startedAt > lastEdit && startedAt > lastFailure) {
              checks.test = position;
            }
          }

          if (
            (purpose === 'test' || matchedKinds.includes('test')) &&
            startedAt > lastEdit &&
            startedAt > lastFailure &&
            (lastRun > lastEdit || previewReady)
          ) {
            lastPassingTest = position;
          }
        }
      }

      const id = getToolCallId(part);

      if (
        id &&
        name.startsWith('project_') &&
        output.status !== 'waiting-for-install' &&
        (!isProcessRunningStatus(output.status) || output.previewReady === true)
      ) {
        evidence.push(id);
      }
    }
  }

  const latestPassingCheck = Math.max(lastPassingTest, checks.test, checks.build, checks.typecheck);
  const tested = lastPassingTest > lastEdit && lastPassingTest > lastFailure && lastPassingTest >= 0;
  const active = enabled && userIndex >= 0 && !informational;
  const ran = (lastRun > lastEdit && lastRun >= 0) || previewReady;
  const needsRepair = lastFailure > Math.max(lastEdit, latestPassingCheck);
  const needsCommandRepair = lastCommandFailure > Math.max(lastEdit, latestPassingCheck);

  const rawProgress = {
    status: 'pending' as 'inactive' | 'blocked' | 'ready' | 'limited' | 'pending',
    plan,
    edited: lastEdit >= 0,
    needsRepair,
    needsCommandRepair,
    retryCreatePath,
    installingProcessId,
    ran,
    previewReady,
    tested,
    steps,
    maxSteps,
    evidence,
    pendingProjectCalls,
    denied,
    blocked,
    lastEditPosition: lastEdit,
    lastFailurePosition: lastFailure,
    checks,
    everPassed,
    lastFailureSummary: needsRepair ? lastFailureSummary : undefined,
  };

  const completed = options?.projectInfo
    ? completedAt > lastEdit &&
      completedAt > lastFailure &&
      !pendingProjectCalls &&
      Boolean(plan) &&
      evaluateCompletion(rawProgress, options.projectInfo).complete
    : completedAt > lastEdit &&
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
        : steps >= maxSteps
          ? 'limited'
          : 'pending';

  return {
    ...rawProgress,
    status,
  };
}

export function evaluateCompletion(progress: AgentLoopProgress, projectInfo: ProjectInfo): CompletionEvaluation {
  const missing: string[] = [];

  if (progress.pendingProjectCalls) {
    missing.push('Wait for pending project tool calls to finish.');
  }

  if (progress.denied) {
    missing.push('A required tool approval was denied.');
  }

  if (progress.blocked) {
    missing.push('Task is blocked and cannot complete.');
  }

  if (!projectInfo.hasPackageJson) {
    /*
     * Plain static sites without package.json have no build or test pipeline;
     * their local HTTP preview server is started by post-turn bootstrap after the
     * turn ends, so requiring previewReady here (even via plan.requiresPreview)
     * would deadlock the agent loop.
     */
    if (!projectInfo.hasRootIndexHtml) {
      missing.push('Create root index.html (or package.json) for the project.');
    }

    if (progress.lastFailurePosition > progress.lastEditPosition && progress.needsRepair) {
      missing.push(
        progress.lastFailureSummary?.summary
          ? `The last edit or command failed: ${progress.lastFailureSummary.summary}`
          : 'Resolve the failed edit before completing.',
      );
    }

    return {
      complete: missing.length === 0,
      missing,
    };
  }

  if (!progress.previewReady) {
    missing.push('The preview never started.');
  }

  const requiredCheck = getRequiredProjectCheck(projectInfo);

  if (requiredCheck !== 'none') {
    const checkPos = progress.checks[requiredCheck];

    const hasPassingCheckAfterEdit =
      checkPos >= 0 && checkPos > progress.lastEditPosition && checkPos > progress.lastFailurePosition;

    if (!hasPassingCheckAfterEdit) {
      const everPos = progress.everPassed[requiredCheck];
      const failureSummary = progress.lastFailureSummary;

      if (failureSummary && (failureSummary.kind === requiredCheck || !failureSummary.kind)) {
        const label =
          requiredCheck === 'build'
            ? 'The build failed'
            : requiredCheck === 'test'
              ? 'Tests failed'
              : 'Typecheck failed';
        missing.push(`${label}: ${failureSummary.summary}`);
      } else if (everPos >= 0 && progress.lastEditPosition > everPos) {
        const target =
          requiredCheck === 'build' ? 'the build' : requiredCheck === 'test' ? 'the test script' : 'npx tsc --noEmit';
        missing.push(`Files were edited after the last check; re-run ${target}.`);
      } else if (requiredCheck === 'test') {
        missing.push('Run the test script and confirm it passes.');
      } else if (requiredCheck === 'build') {
        missing.push('Run the build script and confirm it passes.');
      } else {
        missing.push('Run npx tsc --noEmit and confirm it passes.');
      }
    }
  } else if (progress.needsRepair) {
    missing.push(
      progress.lastFailureSummary?.summary
        ? `Resolve the latest error: ${progress.lastFailureSummary.summary}`
        : 'Resolve the latest failed command or edit.',
    );
  }

  return {
    complete: missing.length === 0,
    missing,
  };
}

export function formatUnmetCompletionNotice(
  missing: string[],
  context?: { limited?: boolean; aborted?: boolean; endedWithError?: boolean },
): string {
  const header = context?.aborted
    ? 'Stopped before completion. Still missing:'
    : context?.limited
      ? 'Reached the step limit before finishing. Still missing:'
      : context?.endedWithError
        ? 'The run ended with an error before finishing. Still missing:'
        : 'The agent stopped before all completion checks passed:';

  const items = missing.length > 0 ? missing : ['Completion criteria are not yet verified.'];

  return `${header}\n${items.map((item) => `- ${item}`).join('\n')}`;
}

export function buildCompletionNudgePrompt(missing: string[]): string {
  const summary = missing.map((item) => `- ${item}`).join('\n');

  return `You stopped with text before completing the build. Remaining requirements:\n${summary}\nDo not summarize yet—call tools now to finish the missing items above, then call agent_complete.`;
}

export function getAgentCompletionProblems(progress: AgentLoopProgress, projectInfo?: ProjectInfo) {
  if (projectInfo) {
    const problems: string[] = [];

    if (progress.status === 'inactive') {
      problems.push('There is no active build task.');
    }

    if (!progress.plan) {
      problems.push('Record a plan with explicit completion criteria using agent_plan.');
    }

    return [...problems, ...evaluateCompletion(progress, projectInfo).missing];
  }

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

export function getAgentLoopInstructions(progress: AgentLoopProgress, projectInfo?: ProjectInfo) {
  if (progress.status === 'inactive') {
    return '';
  }

  if (progress.status === 'blocked') {
    return 'Stop using tools. Explain the blocker or denied operation and list unmet completion criteria without claiming success.';
  }

  if (progress.status === 'limited') {
    return `The ${progress.maxSteps}-step task limit was reached. Stop using tools and report actual progress, unmet completion criteria, and checks that did not pass.`;
  }

  if (progress.status === 'ready') {
    return 'The completion gate accepted this task. Summarize the relevant changed files, passing checks, and fulfilled criteria. Do not start unrelated work.';
  }

  const requiredCheck = projectInfo ? getRequiredProjectCheck(projectInfo) : 'test';
  const isStaticSite = Boolean(projectInfo && !projectInfo.hasPackageJson);
  const evaluation = projectInfo ? evaluateCompletion(progress, projectInfo) : undefined;

  const checkGuidance = isStaticSite
    ? 'For a plain static site without package.json, writing a working root index.html (with CSS/JS) completes the build; post-turn bootstrap starts the static preview automatically—do NOT run npm run dev or tests.'
    : requiredCheck === 'test'
      ? 'After the latest edit, run the package.json "test" script and start/confirm the running preview.'
      : requiredCheck === 'build'
        ? 'After the latest edit, run the package.json "build" script and start/confirm the running preview.'
        : requiredCheck === 'typecheck'
          ? 'After the latest edit, run npx tsc --noEmit and start/confirm the running preview.'
          : 'After the latest edit, start and confirm the running preview.';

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
          : isStaticSite
            ? !projectInfo?.hasRootIndexHtml || !progress.edited
              ? 'Write complete static files including root index.html with project_write_file, then call agent_complete.'
              : 'Call agent_complete alone and report every recorded criterion by its exact ID.'
            : !progress.edited
              ? 'Use project_write_file to create a file or replace a starter placeholder with complete source. For targeted edits, use project_replace_lines after a numbered read. Implement the requested change before reporting completion.'
              : evaluation
                ? !progress.previewReady &&
                  (requiredCheck === 'none' || progress.checks[requiredCheck] > progress.lastEditPosition)
                  ? 'Continue implementing any remaining planned files/features first; once code changes are complete, start or confirm the running app preview (project_run_command with purpose="run") so previewReady is true.'
                  : !evaluation.complete
                    ? `Continue implementing all planned files and features across as many tool steps as needed; once implementation is complete, satisfy remaining verification: ${evaluation.missing.join(' ')}`
                    : 'Call agent_complete alone and report every recorded criterion by its exact ID. The server attaches evidence from successful project tool calls automatically; do not provide process IDs, command names, or guessed evidence IDs.'
                : !progress.ran
                  ? 'Continue implementing any remaining planned files first, then run the changed app or program with project_run_command and purpose="run".'
                  : !progress.tested
                    ? 'After finishing all planned edits, run the smallest relevant check with project_run_command and purpose="test". Wait for exit code 0; repair failures before continuing.'
                    : progress.plan?.requiresPreview && !progress.previewReady
                      ? 'Start or inspect the app preview now. Confirm it is running before completing.'
                      : 'Call agent_complete alone and report every recorded criterion by its exact ID. The server attaches evidence from successful project tool calls automatically; do not provide process IDs, command names, or guessed evidence IDs.';

  return `Follow Plan -> edit -> verify -> complete. ${checkGuidance} Any edit after a passing check requires fresh verification. Call agent_complete alone only after all planned files and checks are complete; the server attaches evidence from successful project tool calls automatically. Use outcome blocked ONLY for a hard external blocker (missing credentials, denied permission, or an unrecoverable environment failure)—never use outcome blocked just because a task requires multiple files or components.
NEXT REQUIRED ACTION: ${nextAction}
Do not send a prose response while this action is pending. Remaining task steps: ${Math.max(0, progress.maxSteps - progress.steps)}. Confirmed: plan=${Boolean(progress.plan)}, edits=${progress.edited}, run=${progress.ran}, passing check after latest changes=${progress.tested || Boolean(evaluation?.complete)}, preview=${progress.previewReady}.
Recorded criteria: ${JSON.stringify(progress.plan?.criteria ?? [])}. Report each criterion by its exact ID; the server attaches successful project tool-call evidence automatically.`;
}
