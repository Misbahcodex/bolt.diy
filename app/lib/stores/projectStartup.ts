import { atom } from 'nanostores';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('ProjectStartup');

export const INSTALL_WATCHDOG_TIMEOUT_MS = 6 * 60_000;
export const START_WATCHDOG_TIMEOUT_MS = 90_000;
export const MISSING_PREVIEW_TIMEOUT_MS = 20_000;

export type ProjectStartupPhase = 'idle' | 'installing' | 'starting' | 'running' | 'failed';

export type ProjectStartSource =
  'startRestoredProject' | 'post-turn-bootstrap' | 'action-runner' | 'bolt-shell' | 'project_run_command';

export type ProjectStartKind = 'install' | 'dev' | 'static';

export interface ProjectStartupState {
  phase: ProjectStartupPhase;
  source?: ProjectStartSource;
  kind?: ProjectStartKind;
  command?: string;
  generation: number;
  error?: string;
}

export const projectStartupState = atom<ProjectStartupState>({
  phase: 'idle',
  generation: 0,
});

export const lastTurnFinishedAt = atom<number | undefined>(undefined);

let watchdogTimer: ReturnType<typeof setTimeout> | undefined;

function clearWatchdog() {
  if (watchdogTimer) {
    clearTimeout(watchdogTimer);
    watchdogTimer = undefined;
  }
}

function summarizeCommand(command?: string): string {
  if (!command) {
    return '';
  }

  return command.length > 80 ? `${command.slice(0, 77)}...` : command;
}

function scheduleWatchdog(phase: 'installing' | 'starting', generation: number, command?: string) {
  clearWatchdog();

  const timeoutMs = phase === 'installing' ? INSTALL_WATCHDOG_TIMEOUT_MS : START_WATCHDOG_TIMEOUT_MS;

  watchdogTimer = setTimeout(() => {
    watchdogTimer = undefined;

    const current = projectStartupState.get();

    if (current.generation !== generation || current.phase !== phase) {
      return;
    }

    const reason =
      phase === 'installing'
        ? 'Dependency installation timed out after 6 minutes with no output.'
        : 'Dev server failed to open a preview port within 90 seconds.';

    logger.warn(`[Startup] Watchdog timed out: source=${current.source ?? 'system'} phase=${phase} reason="${reason}"`);
    projectStartupState.set({
      phase: 'failed',
      source: current.source,
      kind: current.kind,
      command: command ?? current.command,
      generation,
      error: reason,
    });
  }, timeoutMs);
}

export interface TryBeginStartupResult {
  allowed: boolean;
  decision: string;
}

/**
 * Claim the single project startup lifecycle slot across all command runners
 * (`startRestoredProject`, `post-turn-bootstrap`, `ActionRunner`, `BoltShell`, `project_run_command`).
 */
export function tryBeginProjectStartup(options: {
  source: ProjectStartSource;
  kind: ProjectStartKind;
  command?: string;
  generation: number;
  allowSameSource?: boolean;
}): TryBeginStartupResult {
  const current = projectStartupState.get();
  const cmdSummary = summarizeCommand(options.command);
  const sameGeneration = current.generation === options.generation;

  if (
    sameGeneration &&
    (current.phase === 'installing' || current.phase === 'starting' || current.phase === 'running')
  ) {
    const canOverrideSameSource = Boolean(options.allowSameSource && current.source === options.source);

    if (!canOverrideSameSource) {
      const decision = `skip-already-${current.phase}`;
      logger.debug(`[Startup] source=${options.source} command="${cmdSummary}" decision=${decision}`);

      return { allowed: false, decision };
    }
  }

  const nextPhase: ProjectStartupPhase = options.kind === 'install' ? 'installing' : 'starting';
  logger.debug(`[Startup] source=${options.source} command="${cmdSummary}" decision=allow-${nextPhase}`);

  projectStartupState.set({
    phase: nextPhase,
    source: options.source,
    kind: options.kind,
    command: options.command,
    generation: options.generation,
  });
  scheduleWatchdog(nextPhase, options.generation, options.command);

  return { allowed: true, decision: `allow-${nextPhase}` };
}

/** Transition the shared startup phase (optionally only if the caller owns the active startup). */
export function markProjectStartupPhase(update: {
  phase: ProjectStartupPhase;
  source?: ProjectStartSource;
  kind?: ProjectStartKind;
  command?: string;
  generation: number;
  error?: string;
  onlyIfActiveSource?: boolean;
}): void {
  const current = projectStartupState.get();

  if (current.generation > update.generation) {
    return;
  }

  if (update.onlyIfActiveSource && update.source && current.source && current.source !== update.source) {
    return;
  }

  const cmdSummary = summarizeCommand(update.command ?? current.command);
  logger.debug(
    `[Startup] source=${update.source ?? current.source ?? 'system'} command="${cmdSummary}" decision=state->${update.phase}`,
  );

  projectStartupState.set({
    phase: update.phase,
    source: update.phase === 'idle' ? undefined : (update.source ?? current.source),
    kind: update.phase === 'idle' ? undefined : (update.kind ?? current.kind),
    command: update.phase === 'idle' ? undefined : (update.command ?? current.command),
    generation: update.generation,
    error: update.error,
  });

  if (update.phase === 'installing' || update.phase === 'starting') {
    scheduleWatchdog(update.phase, update.generation, update.command ?? current.command);
  } else {
    clearWatchdog();
  }
}

/** Reset the inactivity watchdog when an installing or starting process produces output. */
export function touchProjectStartupActivity(generation?: number): void {
  const current = projectStartupState.get();

  if (generation !== undefined && current.generation !== generation) {
    return;
  }

  if (current.phase === 'installing' || current.phase === 'starting') {
    scheduleWatchdog(current.phase, current.generation, current.command);
  }
}

/** Record that a build turn or project load finished so preview recovery can monitor for missing previews. */
export function markTurnFinishedForPreview(timestamp = Date.now()): void {
  lastTurnFinishedAt.set(timestamp);
}

/** Reset shared project startup state back to idle (e.g. on chat/project switch). */
export function resetProjectStartupState(generation: number): void {
  clearWatchdog();
  lastTurnFinishedAt.set(undefined);

  const current = projectStartupState.get();
  logger.debug(
    `[Startup] source=reset command="${summarizeCommand(current.command)}" decision=reset-idle prev=${current.phase}`,
  );
  projectStartupState.set({
    phase: 'idle',
    generation,
  });
}

/** Test-only helper for driving Preview startup state assertions directly. */
export function setProjectStartupStateForTest(state: ProjectStartupState): void {
  clearWatchdog();
  projectStartupState.set(state);
}
