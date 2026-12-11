import type { ProjectProcessSnapshot } from '~/lib/runtime/projectMcp';
import type { PreviewInfo } from '~/lib/stores/previews';
import type { ActionAlert } from '~/types/actions';
import type { ProgressAnnotation } from '~/types/context';
import { WORK_DIR } from '~/utils/constants';
import { getLanguageFromExtension } from '~/utils/getLanguageFromExtension';

export const DEFAULT_CHAT_PANEL_WIDTH = 400;
export const MIN_CHAT_PANEL_WIDTH = 320;
export const MAX_CHAT_PANEL_WIDTH = 560;
export const CHAT_WIDTH_STEP_PX = 16;

export const SIDEBAR_RAIL_WIDTH_PX = 56;
export const SIDEBAR_EXPANDED_WIDTH_PX = 230;
export const DEFAULT_TERMINAL_PANEL_PERCENT = 25;

export const CHAT_WIDTH_STORAGE_KEY = 'orix_chat_panel_width';
export const SIDEBAR_COLLAPSED_STORAGE_KEY = 'orix_sidebar_collapsed';
export const TERMINAL_OPEN_STORAGE_KEY = 'orix_terminal_open';
export const TERMINAL_SIZE_STORAGE_KEY = 'orix_terminal_size';
export const FILE_TREE_COLLAPSED_STORAGE_KEY = 'orix_file_tree_collapsed';

export type DevServerTone = 'success' | 'warning' | 'error' | 'muted';

export interface DevServerStatus {
  label: string;
  tone: DevServerTone;
  port?: number;
}

function safeReadStorage(key: string): string | null {
  if (typeof window === 'undefined') {
    return null;
  }

  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeWriteStorage(key: string, value: string): void {
  if (typeof window === 'undefined') {
    return;
  }

  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

/** Clamp the split-pane chat column width to the supported desktop range. */
export function clampChatPanelWidth(width: number): number {
  if (!Number.isFinite(width)) {
    return DEFAULT_CHAT_PANEL_WIDTH;
  }

  return Math.min(MAX_CHAT_PANEL_WIDTH, Math.max(MIN_CHAT_PANEL_WIDTH, Math.round(width)));
}

/** Read the persisted split-pane chat width, falling back to 400px. */
export function readStoredChatPanelWidth(): number {
  const raw = safeReadStorage(CHAT_WIDTH_STORAGE_KEY);

  if (raw === null) {
    return DEFAULT_CHAT_PANEL_WIDTH;
  }

  const parsed = Number(raw);

  return clampChatPanelWidth(parsed);
}

/** Persist the split-pane chat width in localStorage. */
export function writeStoredChatPanelWidth(width: number): void {
  safeWriteStorage(CHAT_WIDTH_STORAGE_KEY, String(clampChatPanelWidth(width)));
}

/** Resolve whether the left sidebar should start collapsed for the current route mode. */
export function readStoredSidebarCollapsed(chatStarted: boolean): boolean {
  if (!chatStarted) {
    return false;
  }

  const stored = safeReadStorage(SIDEBAR_COLLAPSED_STORAGE_KEY);

  if (stored === 'false') {
    return false;
  }

  if (stored === 'true') {
    return true;
  }

  return true;
}

/** Persist the user's explicit sidebar rail toggle choice. */
export function writeStoredSidebarCollapsed(collapsed: boolean): void {
  safeWriteStorage(SIDEBAR_COLLAPSED_STORAGE_KEY, collapsed ? 'true' : 'false');
}

/** Read stored bottom terminal open/closed state if present. */
export function readStoredTerminalOpen(): boolean | undefined {
  const stored = safeReadStorage(TERMINAL_OPEN_STORAGE_KEY);

  if (stored === 'true') {
    return true;
  }

  if (stored === 'false') {
    return false;
  }

  return undefined;
}

/** Persist bottom terminal open/closed state. */
export function writeStoredTerminalOpen(open: boolean): void {
  safeWriteStorage(TERMINAL_OPEN_STORAGE_KEY, open ? 'true' : 'false');
}

/** Read stored bottom terminal height percentage (15-60), defaulting to 25. */
export function readStoredTerminalSize(): number {
  const raw = safeReadStorage(TERMINAL_SIZE_STORAGE_KEY);

  if (raw === null) {
    return DEFAULT_TERMINAL_PANEL_PERCENT;
  }

  const parsed = Number(raw);

  if (!Number.isFinite(parsed)) {
    return DEFAULT_TERMINAL_PANEL_PERCENT;
  }

  return Math.min(60, Math.max(15, Math.round(parsed)));
}

/** Persist bottom terminal height percentage. */
export function writeStoredTerminalSize(sizePercent: number): void {
  if (!Number.isFinite(sizePercent)) {
    return;
  }

  const clamped = Math.min(60, Math.max(15, Math.round(sizePercent)));
  safeWriteStorage(TERMINAL_SIZE_STORAGE_KEY, String(clamped));
}

/** Read persisted file tree collapse preference. */
export function readStoredFileTreeCollapsed(): boolean {
  return safeReadStorage(FILE_TREE_COLLAPSED_STORAGE_KEY) === 'true';
}

/** Persist file tree collapse preference. */
export function writeStoredFileTreeCollapsed(collapsed: boolean): void {
  safeWriteStorage(FILE_TREE_COLLAPSED_STORAGE_KEY, collapsed ? 'true' : 'false');
}

/** Derive status bar dev server state from existing preview, process, progress, and alert stores. */
export function deriveDevServerStatus(params: {
  actionAlert?: ActionAlert;
  progressAnnotations?: ProgressAnnotation[];
  processSnapshot?: ProjectProcessSnapshot;
  previews?: PreviewInfo[];
}): DevServerStatus {
  const { actionAlert, progressAnnotations = [], processSnapshot, previews = [] } = params;

  if (
    actionAlert?.type === 'error' &&
    /install failed|preview server failed/i.test(`${actionAlert.title ?? ''} ${actionAlert.description ?? ''}`)
  ) {
    return { label: 'Install failed', tone: 'error' };
  }

  const readyPreview = previews.find((preview) => preview.ready) ?? previews[0];

  if (readyPreview?.ready) {
    return {
      label: `Running on :${readyPreview.port}`,
      tone: 'success',
      port: readyPreview.port,
    };
  }

  const hasBootstrapProgress = progressAnnotations.some(
    (item) => (item.label === 'bootstrap-install' || item.label === 'bootstrap-dev') && item.status === 'in-progress',
  );

  if (
    processSnapshot?.hasRunningInstall ||
    processSnapshot?.hasRunningDevServer ||
    processSnapshot?.hasRunningStaticServer ||
    hasBootstrapProgress ||
    Boolean(readyPreview)
  ) {
    return { label: 'Starting', tone: 'warning' };
  }

  return { label: 'Stopped', tone: 'muted' };
}

/** Convert an absolute WebContainer file path into a workspace-relative display path. */
export function formatRelativeFilePath(filePath?: string): string | undefined {
  if (!filePath) {
    return undefined;
  }

  const workDirPrefix = `${WORK_DIR}/`;

  return filePath.startsWith(workDirPrefix) ? filePath.slice(workDirPrefix.length) : filePath;
}

/** Resolve a readable language label for a workspace file path. */
export function getEditorLanguageLabel(filePath?: string): string | undefined {
  if (!filePath) {
    return undefined;
  }

  const fileName = filePath.split('/').pop() ?? '';
  const dotIndex = fileName.lastIndexOf('.');

  if (dotIndex <= 0 || dotIndex === fileName.length - 1) {
    return 'plaintext';
  }

  const ext = fileName.slice(dotIndex + 1).toLowerCase();

  return getLanguageFromExtension(ext);
}
