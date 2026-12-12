import { toast } from 'react-toastify';
import {
  callProjectMcpTool,
  getProjectProcessSnapshot,
  getRestoredProjectErrorDetails,
  startRestoredProject,
  stopAllProjectProcesses,
} from './projectMcp';
import { chatId } from '~/lib/persistence/useChatHistory';
import { resetProjectStartupState } from '~/lib/stores/projectStartup';
import { workbenchStore } from '~/lib/stores/workbench';
import { webcontainer } from '~/lib/webcontainer';
import { WORK_DIR } from '~/utils/constants';
import { createScopedLogger } from '~/utils/logger';
import {
  findRootPackageJson,
  formatBootstrapInstallError,
  hasProjectNodeModules,
  hasRootIndexHtml,
  shouldBootstrapProject,
} from '~/utils/projectBootstrap';
import { detectProjectCommands } from '~/utils/projectCommands';
import { buildStaticServerCommand, STATIC_PREVIEW_PORT } from '~/utils/staticServer';

const logger = createScopedLogger('RestartPreview');

let inFlightRestart: Promise<void> | undefined;

/**
 * Stop any tracked dev/install/static processes, reset the shared startup state
 * to idle, and restart through the single `shouldBootstrapProject` + `startRestoredProject` path.
 */
export async function restartProjectPreview(): Promise<void> {
  if (inFlightRestart) {
    return inFlightRestart;
  }

  inFlightRestart = (async () => {
    const generation = workbenchStore.projectGeneration.get();
    const activeChatId = chatId.get() ?? 'default';

    await stopAllProjectProcesses();
    resetProjectStartupState(generation);
    workbenchStore.clearAlert();

    const filesMap = workbenchStore.files.get();
    const rootPackage = findRootPackageJson(filesMap);
    const hasNodeModules = rootPackage ? await hasProjectNodeModules(webcontainer, rootPackage.directory) : false;
    const processSnapshot = getProjectProcessSnapshot();

    const decision = shouldBootstrapProject({
      packageJsonContent: rootPackage?.content,
      hasRootIndexHtml: hasRootIndexHtml(filesMap),
      isStreaming: false,
      hasPendingContinuation: false,
      isTurnActive: false,
      endedWithError: false,
      endedWithBudgetExceeded: false,
      hasReadyPreview: false,
      hasRunningDevServer: false,
      hasRunningInstall: false,
      hasRunningStaticServer: false,
      hasNodeModules,
      lastInstalledPackageJson: processSnapshot.lastInstalledPackageJson,
    });

    if (decision === 'none') {
      return;
    }

    const workDirPrefix = `${WORK_DIR}/`;

    const projectFiles = Object.entries(filesMap).flatMap(([filePath, entry]) => {
      if (entry?.type !== 'file') {
        return [];
      }

      const relativePath = filePath.startsWith(workDirPrefix) ? filePath.slice(workDirPrefix.length) : filePath;

      return relativePath.split('/').includes('node_modules') ? [] : [{ path: relativePath, content: entry.content }];
    });

    const detected = await detectProjectCommands(projectFiles);

    const commands =
      decision === 'static-serve'
        ? {
            type: 'Static',
            setupCommand: '',
            startCommand: buildStaticServerCommand(STATIC_PREVIEW_PORT),
            followupMessage: '',
          }
        : {
            ...detected,
            setupCommand: decision === 'install-and-dev' ? detected.setupCommand : '',
          };

    try {
      await startRestoredProject(commands, {
        generation,
        chatId: activeChatId,
        callTool: callProjectMcpTool,
        getProcessSnapshot: getProjectProcessSnapshot,
      });
    } catch (error) {
      logger.error('Failed to restart preview', error);

      const details = getRestoredProjectErrorDetails(error);
      const stage = details?.stage ?? (commands.setupCommand ? 'install' : 'start');
      const command = details?.command ?? (stage === 'install' ? commands.setupCommand : commands.startCommand) ?? '';

      const formatted = formatBootstrapInstallError(
        command,
        details?.exitCode,
        details?.output,
        details?.errorText ?? (error instanceof Error ? error.message : String(error)),
      );

      const title = stage === 'start' ? 'Preview Server Failed' : formatted.title;

      workbenchStore.actionAlert.set({
        type: 'error',
        title,
        description: formatted.description,
        content: formatted.content,
        source: 'terminal',
      });
      toast.error(title);
    }
  })().finally(() => {
    inFlightRestart = undefined;
  });

  return inFlightRestart;
}
