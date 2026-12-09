import type { WebContainer } from '@webcontainer/api';
import { isToolUIPart, type UIMessage } from 'ai';
import { getMessageParts } from '~/lib/persistence/messageMigration';
import type { FileMap } from '~/lib/stores/files';
import { WORK_DIR } from '~/utils/constants';

export type BootstrapAction = 'none' | 'install-and-dev' | 'dev-only' | 'static-serve';

export interface ProjectBootstrapState {
  packageJsonContent?: string | null;
  hasRootIndexHtml?: boolean;
  isStreaming: boolean;
  hasPendingContinuation: boolean;
  isTurnActive: boolean;
  endedWithError: boolean;
  endedWithBudgetExceeded: boolean;
  hasReadyPreview: boolean;
  hasRunningDevServer: boolean;
  hasRunningInstall: boolean;
  hasRunningStaticServer?: boolean;
  hasNodeModules: boolean;
  lastInstalledPackageJson?: string | null;
}

const ANSI_ESCAPE_REGEX = /\x1b\[[0-9;]*[A-Za-z]/g;

const INCOMPLETE_TOOL_STATES = new Set([
  'input-streaming',
  'input-available',
  'approval-requested',
  'approval-responded',
]);

export const STATIC_PREVIEW_RELOAD_DEBOUNCE_MS = 800;

export function shouldAutoReloadStaticPreview(options: {
  previews: Array<{ port: number; ready: boolean }>;
  hasRunningStaticServer: boolean;
  hasRunningDevServer: boolean;
  packageJsonContent?: string | null;
}): boolean {
  const hasReadyPreview = options.previews.some((preview) => preview.ready);

  if (!hasReadyPreview || options.hasRunningDevServer) {
    return false;
  }

  return options.hasRunningStaticServer || options.packageJsonContent == null;
}

/**
 * Decide whether the project needs dependency installation and/or a dev server
 * once a chat turn has fully settled.
 */
export function shouldBootstrapProject(state: ProjectBootstrapState): BootstrapAction {
  if (state.isStreaming || state.hasPendingContinuation || state.isTurnActive) {
    return 'none';
  }

  if (state.endedWithError || state.endedWithBudgetExceeded) {
    return 'none';
  }

  if (state.hasRunningDevServer || state.hasRunningInstall) {
    return 'none';
  }

  if (state.packageJsonContent == null) {
    if (!state.hasRootIndexHtml || state.hasReadyPreview || state.hasRunningStaticServer) {
      return 'none';
    }

    return 'static-serve';
  }

  if (state.hasReadyPreview && !state.hasRunningStaticServer) {
    return 'none';
  }

  const packageJsonChanged =
    state.lastInstalledPackageJson != null && state.packageJsonContent !== state.lastInstalledPackageJson;

  if (!state.hasNodeModules || packageJsonChanged) {
    return 'install-and-dev';
  }

  return 'dev-only';
}

/**
 * Return true if an `index.html` file exists directly at the project root.
 */
export function hasRootIndexHtml(files: FileMap): boolean {
  const workDirPrefix = `${WORK_DIR}/`;

  return Object.entries(files).some(([fullPath, entry]) => {
    if (entry?.type !== 'file') {
      return false;
    }

    const relativePath = fullPath.startsWith(workDirPrefix) ? fullPath.slice(workDirPrefix.length) : fullPath;

    return relativePath === 'index.html';
  });
}

/**
 * Find the shallowest package.json in the project workspace, matching
 * `detectProjectCommands` precedence.
 */
export function findRootPackageJson(files: FileMap): { path: string; directory: string; content: string } | undefined {
  const workDirPrefix = `${WORK_DIR}/`;

  const manifests = Object.entries(files).flatMap(([fullPath, entry]) => {
    if (entry?.type !== 'file') {
      return [];
    }

    const relativePath = fullPath.startsWith(workDirPrefix) ? fullPath.slice(workDirPrefix.length) : fullPath;

    if (relativePath.split('/').includes('node_modules') || relativePath.split('/').at(-1) !== 'package.json') {
      return [];
    }

    return [
      {
        path: relativePath,
        directory: relativePath.split('/').slice(0, -1).join('/'),
        content: entry.content,
      },
    ];
  });

  manifests.sort((a, b) => a.path.split('/').length - b.path.split('/').length || a.path.localeCompare(b.path));

  return manifests[0];
}

/**
 * Check the WebContainer filesystem directly for `node_modules` because the
 * workbench file watcher excludes `node_modules` directories.
 */
export async function hasProjectNodeModules(
  webcontainerPromise: Promise<WebContainer>,
  projectDirectory = '',
): Promise<boolean> {
  try {
    const wc = await webcontainerPromise;
    const target = projectDirectory ? `${projectDirectory}/node_modules` : 'node_modules';
    await wc.fs.readdir(target);

    return true;
  } catch {
    return false;
  }
}

/**
 * Return true if the latest assistant step still has client tool calls waiting
 * for input, approval, or execution before an automatic continuation can fire.
 */
export function hasIncompleteClientToolCalls(messages: UIMessage[]): boolean {
  const last = messages.at(-1);

  if (!last || last.role !== 'assistant') {
    return false;
  }

  const parts = getMessageParts(last) ?? [];
  const stepStart = parts.findLastIndex((part) => (part as { type?: string }).type === 'step-start');

  return parts.slice(stepStart + 1).some((part) => {
    if (!isToolUIPart(part as Parameters<typeof isToolUIPart>[0])) {
      return false;
    }

    const typed = part as { providerExecuted?: boolean; state?: string };

    return !typed.providerExecuted && typed.state !== undefined && INCOMPLETE_TOOL_STATES.has(typed.state);
  });
}

/**
 * Format a failed dependency install error with the tail of command output so
 * users see the actionable reason directly in the alert UI.
 */
export function formatBootstrapInstallError(
  command: string,
  exitCode: number | undefined,
  output: string | undefined,
  fallbackError?: string,
): { title: string; description: string; content: string } {
  const cleanedOutput = (output ?? '')
    .replace(ANSI_ESCAPE_REGEX, '')
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0);

  const tail = cleanedOutput.slice(-8).join('\n');
  const exitSummary = exitCode !== undefined ? `exit code ${exitCode}` : 'error';
  const summaryBody = tail || fallbackError || 'Dependency installation did not complete.';

  return {
    title: 'Dependency Installation Failed',
    description: `Install failed (${exitSummary}):\n${summaryBody}`.slice(0, 800),
    content: `$ ${command}\n\n${tail || summaryBody}`,
  };
}
