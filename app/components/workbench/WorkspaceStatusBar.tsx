import { useStore } from '@nanostores/react';
import { atom } from 'nanostores';
import React, { useEffect, useState } from 'react';
import {
  deriveDevServerStatus,
  formatRelativeFilePath,
  getEditorLanguageLabel,
  type DevServerTone,
} from './workspaceShell';
import type { ProjectProcessSnapshot } from '~/lib/runtime/projectMcp';
import { restartProjectPreview } from '~/lib/runtime/restartPreview';
import { creditsStore } from '~/lib/stores/credits';
import { lastTurnFinishedAt, MISSING_PREVIEW_TIMEOUT_MS, projectStartupState } from '~/lib/stores/projectStartup';
import { workbenchStore } from '~/lib/stores/workbench';
import type { ProgressAnnotation } from '~/types/context';
import { classNames } from '~/utils/classNames';

const EMPTY_PREVS_ATOM = atom<ReturnType<typeof workbenchStore.previews.get>>([]);
const EMPTY_ALERT_ATOM = atom<ReturnType<typeof workbenchStore.actionAlert.get>>(undefined);
const EMPTY_VIEW_ATOM = atom<'code' | 'diff' | 'preview'>('code');
const EMPTY_FILE_ATOM = atom<string | undefined>(undefined);
const EMPTY_UNSAVED_ATOM = atom<Set<string>>(new Set());

interface WorkspaceStatusBarProps {
  processSnapshot?: ProjectProcessSnapshot;
  progressAnnotations?: ProgressAnnotation[];
  onRestartPreview?: () => void | Promise<void>;
}

const TONE_DOT_CLASS: Record<DevServerTone, string> = {
  success: 'bg-[var(--orix-success)]',
  warning: 'bg-[var(--orix-warning)]',
  error: 'bg-[var(--orix-error)]',
  muted: 'bg-[var(--orix-text-muted)]',
};

export const WorkspaceStatusBar: React.FC<WorkspaceStatusBarProps> = ({
  processSnapshot,
  progressAnnotations = [],
  onRestartPreview,
}) => {
  const previews = useStore(workbenchStore.previews ?? EMPTY_PREVS_ATOM);
  const actionAlert = useStore(workbenchStore.actionAlert ?? EMPTY_ALERT_ATOM);
  const currentView = useStore(workbenchStore.currentView ?? EMPTY_VIEW_ATOM);
  const selectedFile = useStore(workbenchStore.selectedFile ?? EMPTY_FILE_ATOM);
  const unsavedFiles = useStore(workbenchStore.unsavedFiles ?? EMPTY_UNSAVED_ATOM);
  const creditsState = useStore(creditsStore);
  const startupState = useStore(projectStartupState);
  const turnFinishedAt = useStore(lastTurnFinishedAt);
  const [missingAfterTurnTimedOut, setMissingAfterTurnTimedOut] = useState(false);

  const hasReadyPreview = previews.some((preview) => preview.ready);

  useEffect(() => {
    if (
      hasReadyPreview ||
      turnFinishedAt === undefined ||
      startupState.phase === 'installing' ||
      startupState.phase === 'starting'
    ) {
      setMissingAfterTurnTimedOut(false);

      return undefined;
    }

    const elapsed = Date.now() - turnFinishedAt;
    const remaining = Math.max(0, MISSING_PREVIEW_TIMEOUT_MS - elapsed);

    if (remaining === 0) {
      setMissingAfterTurnTimedOut(true);

      return undefined;
    }

    const timer = setTimeout(() => {
      setMissingAfterTurnTimedOut(true);
    }, remaining);

    return () => clearTimeout(timer);
  }, [hasReadyPreview, turnFinishedAt, startupState.phase]);

  const showRestartButton = startupState.phase === 'failed' || (!hasReadyPreview && missingAfterTurnTimedOut);

  const serverStatus = deriveDevServerStatus({
    actionAlert,
    progressAnnotations,
    processSnapshot,
    previews,
  });

  const relativePath = currentView === 'code' ? formatRelativeFilePath(selectedFile) : undefined;
  const languageLabel = currentView === 'code' ? getEditorLanguageLabel(selectedFile) : undefined;
  const unsavedCount = unsavedFiles instanceof Set ? unsavedFiles.size : 0;
  const creditsBalance = creditsState.configured && creditsState.account ? creditsState.account.balance : undefined;

  return (
    <footer
      aria-label="Workspace status"
      className="hidden md:flex h-7 shrink-0 items-center justify-between gap-4 border-t border-[var(--orix-border)] bg-[var(--orix-panel)] px-3 text-xs text-[var(--orix-text-muted)] select-none"
    >
      <div className="flex items-center gap-2 min-w-0">
        <span
          className={classNames('inline-block h-2 w-2 rounded-full shrink-0', TONE_DOT_CLASS[serverStatus.tone])}
          aria-hidden="true"
        />
        <span className="text-[var(--orix-text)] font-medium whitespace-nowrap">{serverStatus.label}</span>
        {showRestartButton && (
          <button
            type="button"
            onClick={() => void (onRestartPreview ? onRestartPreview() : restartProjectPreview())}
            aria-label="Restart preview"
            className="inline-flex items-center gap-1 rounded-[var(--orix-radius-control)] border border-[var(--orix-border)] bg-[var(--orix-raised)] px-2 py-0.5 text-[11px] font-medium text-[var(--orix-text)] hover:border-[var(--orix-accent)] transition-colors"
          >
            Restart preview
          </button>
        )}
      </div>

      <div className="flex items-center justify-center gap-2 min-w-0 truncate">
        {relativePath && (
          <>
            <span className="truncate font-mono text-[var(--orix-text)]">{relativePath}</span>
            {languageLabel && (
              <span className="rounded-[var(--orix-radius-control)] border border-[var(--orix-border)] bg-[var(--orix-raised)] px-1.5 py-0 text-[11px] text-[var(--orix-text-muted)]">
                {languageLabel}
              </span>
            )}
          </>
        )}
      </div>

      <div className="flex items-center gap-3 shrink-0">
        <span>{unsavedCount > 0 ? `${unsavedCount} unsaved` : 'Saved'}</span>
        <span aria-hidden="true" className="text-[var(--orix-border)]">
          |
        </span>
        <span className="font-mono text-[var(--orix-text)]">
          {creditsBalance !== undefined ? `${creditsBalance.toFixed(2)} credits` : 'Credits unavailable'}
        </span>
      </div>
    </footer>
  );
};
