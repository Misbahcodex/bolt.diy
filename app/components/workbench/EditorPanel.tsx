import { useStore } from '@nanostores/react';
import * as Tabs from '@radix-ui/react-tabs';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Group, Panel, Separator, type PanelImperativeHandle } from 'react-resizable-panels';
import { FileBreadcrumb } from './FileBreadcrumb';
import { FileTree } from './FileTree';
import { LockManager } from './LockManager';
import { Search } from './Search';
import { readStoredFileTreeCollapsed, writeStoredFileTreeCollapsed } from './workspaceShell';
import {
  CodeMirrorEditor,
  type EditorDocument,
  type EditorSettings,
  type OnChangeCallback as OnEditorChange,
  type OnSaveCallback as OnEditorSave,
  type OnScrollCallback as OnEditorScroll,
} from '~/components/editor/codemirror/CodeMirrorEditor';
import { PanelHeader } from '~/components/ui/PanelHeader';
import { PanelHeaderButton } from '~/components/ui/PanelHeaderButton';
import type { FileMap } from '~/lib/stores/files';
import { themeStore } from '~/lib/stores/theme';
import { workbenchStore } from '~/lib/stores/workbench';
import type { FileHistory } from '~/types/actions';
import { classNames } from '~/utils/classNames';
import { WORK_DIR } from '~/utils/constants';
import { renderLogger } from '~/utils/logger';
import { isMobile } from '~/utils/mobile';

interface EditorPanelProps {
  files?: FileMap;
  unsavedFiles?: Set<string>;
  editorDocument?: EditorDocument;
  selectedFile?: string | undefined;
  isStreaming?: boolean;
  fileHistory?: Record<string, FileHistory>;
  onEditorChange?: OnEditorChange;
  onEditorScroll?: OnEditorScroll;
  onFileSelect?: (value?: string) => void;
  onFileSave?: OnEditorSave;
  onFileReset?: () => void;
  onSyncFiles?: () => void;
  isSyncing?: boolean;
}

const editorSettings: EditorSettings = { tabSize: 2 };

export const EditorPanel = memo(
  ({
    files,
    unsavedFiles,
    editorDocument,
    selectedFile,
    isStreaming,
    fileHistory,
    onFileSelect,
    onEditorChange,
    onEditorScroll,
    onFileSave,
    onFileReset,
    onSyncFiles,
    isSyncing,
  }: EditorPanelProps) => {
    renderLogger.trace('EditorPanel');

    const theme = useStore(themeStore);
    const showTerminal = useStore(workbenchStore.showTerminal);
    const fileTreePanelRef = useRef<PanelImperativeHandle>(null);
    const [fileTreeCollapsed, setFileTreeCollapsed] = useState(false);
    const [openFiles, setOpenFiles] = useState<string[]>(() => (selectedFile ? [selectedFile] : []));

    useEffect(() => {
      const storedCollapsed = readStoredFileTreeCollapsed();
      setFileTreeCollapsed(storedCollapsed);

      if (storedCollapsed) {
        fileTreePanelRef.current?.collapse?.();
      }
    }, []);

    useEffect(() => {
      setOpenFiles((prev) => {
        const filtered = files ? prev.filter((path) => files[path]?.type === 'file') : prev;

        if (selectedFile && files?.[selectedFile]?.type === 'file' && !filtered.includes(selectedFile)) {
          return [...filtered, selectedFile];
        }

        return filtered;
      });
    }, [files, selectedFile]);

    const handleToggleFileTree = useCallback(() => {
      setFileTreeCollapsed((prev) => {
        const next = !prev;
        writeStoredFileTreeCollapsed(next);

        if (next) {
          fileTreePanelRef.current?.collapse?.();
        } else {
          fileTreePanelRef.current?.expand?.();
        }

        return next;
      });
    }, []);

    const handleCloseTab = useCallback(
      (filePath: string) => {
        setOpenFiles((prev) => {
          const idx = prev.indexOf(filePath);
          const next = prev.filter((path) => path !== filePath);

          if (selectedFile === filePath) {
            const fallback = next[Math.min(idx, next.length - 1)];
            onFileSelect?.(fallback);
          }

          return next;
        });
      },
      [onFileSelect, selectedFile],
    );

    const activeFileSegments = useMemo(() => {
      if (!editorDocument) {
        return undefined;
      }

      return editorDocument.filePath.split('/');
    }, [editorDocument]);

    const activeFileUnsaved = useMemo(() => {
      if (!editorDocument || !unsavedFiles) {
        return false;
      }

      return unsavedFiles instanceof Set && unsavedFiles.has(editorDocument.filePath);
    }, [editorDocument, unsavedFiles]);

    return (
      <Group orientation="horizontal" className="h-full">
        <Panel
          panelRef={fileTreePanelRef}
          defaultSize={240}
          minSize={180}
          maxSize={360}
          collapsible
          collapsedSize={0}
          onResize={(size) => {
            const isNowCollapsed = size.inPixels <= 4;

            if (isNowCollapsed !== fileTreeCollapsed) {
              setFileTreeCollapsed(isNowCollapsed);
              writeStoredFileTreeCollapsed(isNowCollapsed);
            }
          }}
          className={classNames(
            'border-r border-[var(--orix-border)] bg-[var(--orix-panel)]',
            fileTreeCollapsed && 'hidden',
          )}
        >
          <div className="h-full">
            <Tabs.Root defaultValue="files" className="flex flex-col h-full">
              <PanelHeader className="w-full text-xs font-medium text-[var(--orix-text-muted)] px-1 bg-[var(--orix-panel)]">
                <div className="h-full flex-shrink-0 flex items-center justify-between w-full">
                  <Tabs.List className="h-full flex-shrink-0 flex items-center gap-0.5">
                    <Tabs.Trigger
                      value="files"
                      className="h-full bg-transparent hover:bg-[var(--orix-raised)] py-0.5 px-2 rounded-[var(--orix-radius-control)] text-xs font-medium text-[var(--orix-text-muted)] hover:text-[var(--orix-text)] data-[state=active]:text-[var(--orix-text)] data-[state=active]:bg-[var(--orix-raised)]"
                    >
                      Files
                    </Tabs.Trigger>
                    <Tabs.Trigger
                      value="search"
                      className="h-full bg-transparent hover:bg-[var(--orix-raised)] py-0.5 px-2 rounded-[var(--orix-radius-control)] text-xs font-medium text-[var(--orix-text-muted)] hover:text-[var(--orix-text)] data-[state=active]:text-[var(--orix-text)] data-[state=active]:bg-[var(--orix-raised)]"
                    >
                      Search
                    </Tabs.Trigger>
                    <Tabs.Trigger
                      value="locks"
                      className="h-full bg-transparent hover:bg-[var(--orix-raised)] py-0.5 px-2 rounded-[var(--orix-radius-control)] text-xs font-medium text-[var(--orix-text-muted)] hover:text-[var(--orix-text)] data-[state=active]:text-[var(--orix-text)] data-[state=active]:bg-[var(--orix-raised)]"
                    >
                      Locks
                    </Tabs.Trigger>
                  </Tabs.List>
                </div>
              </PanelHeader>

              <Tabs.Content value="files" className="flex-grow overflow-auto focus-visible:outline-none">
                <FileTree
                  className="h-full"
                  files={files}
                  hideRoot
                  unsavedFiles={unsavedFiles}
                  fileHistory={fileHistory}
                  rootFolder={WORK_DIR}
                  selectedFile={selectedFile}
                  onFileSelect={onFileSelect}
                />
              </Tabs.Content>

              <Tabs.Content value="search" className="flex-grow overflow-auto focus-visible:outline-none">
                <Search />
              </Tabs.Content>

              <Tabs.Content value="locks" className="flex-grow overflow-auto focus-visible:outline-none">
                <LockManager />
              </Tabs.Content>
            </Tabs.Root>
          </div>
        </Panel>

        {!fileTreeCollapsed && <Separator />}

        <Panel className="flex flex-col min-w-0 bg-[var(--orix-bg)]" minSize={20}>
          {/* Open Editor Tabs */}
          {openFiles.length > 0 && (
            <div
              role="tablist"
              aria-label="Open files"
              className="flex items-center overflow-x-auto border-b border-[var(--orix-border)] bg-[var(--orix-panel)] px-1.5 shrink-0"
            >
              {openFiles.map((filePath) => {
                const fileName = filePath.split('/').pop() ?? filePath;
                const isSelected = selectedFile === filePath;
                const isUnsaved = Boolean(unsavedFiles instanceof Set && unsavedFiles.has(filePath));

                return (
                  <div
                    key={filePath}
                    className={classNames(
                      'group flex items-center gap-1.5 border-r border-[var(--orix-border-subtle)] px-2.5 py-1.5 text-xs shrink-0 transition-colors',
                      isSelected
                        ? 'bg-[var(--orix-bg)] text-[var(--orix-text)] border-b-2 border-b-[var(--orix-accent)] font-medium'
                        : 'bg-transparent text-[var(--orix-text-muted)] hover:bg-[var(--orix-raised)] hover:text-[var(--orix-text)]',
                    )}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={isSelected}
                      onClick={() => onFileSelect?.(filePath)}
                      className="flex items-center gap-1.5 bg-transparent border-0 p-0 text-inherit focus-visible:outline-none focus-visible:shadow-[var(--orix-focus-ring)] rounded-[var(--orix-radius-control)]"
                    >
                      <span className="truncate max-w-[140px]">{fileName}</span>
                      {isUnsaved && (
                        <span
                          aria-label="Unsaved changes"
                          title="Unsaved changes"
                          className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--orix-warning)] shrink-0"
                        />
                      )}
                    </button>
                    <button
                      type="button"
                      aria-label={`Close ${fileName}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        handleCloseTab(filePath);
                      }}
                      className="rounded-[var(--orix-radius-control)] p-0.5 bg-transparent border-0 text-[var(--orix-text-muted)] hover:bg-[var(--orix-raised)] hover:text-[var(--orix-text)] opacity-70 group-hover:opacity-100 focus-visible:outline-none focus-visible:shadow-[var(--orix-focus-ring)]"
                    >
                      <div className="i-ph:x text-[11px]" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {/* Breadcrumb + Code Toolbar */}
          <PanelHeader className="overflow-x-auto bg-[var(--orix-panel)] px-2.5">
            <div className="flex items-center justify-between gap-2 w-full min-w-0 text-xs">
              <div className="flex items-center gap-1.5 min-w-0 flex-1">
                <button
                  type="button"
                  onClick={handleToggleFileTree}
                  aria-label="Toggle file tree"
                  title={fileTreeCollapsed ? 'Show file tree' : 'Hide file tree'}
                  className="p-1 rounded-[var(--orix-radius-control)] bg-transparent border-0 text-[var(--orix-text-muted)] hover:bg-[var(--orix-raised)] hover:text-[var(--orix-text)] focus-visible:outline-none focus-visible:shadow-[var(--orix-focus-ring)] shrink-0"
                >
                  <div
                    className={classNames(
                      'text-sm',
                      fileTreeCollapsed ? 'i-ph:sidebar-simple' : 'i-ph:sidebar-simple-fill',
                    )}
                  />
                </button>

                {activeFileSegments?.length ? (
                  <div className="min-w-0 overflow-x-auto">
                    <FileBreadcrumb pathSegments={activeFileSegments} files={files} onFileSelect={onFileSelect} />
                  </div>
                ) : (
                  <span className="text-[var(--orix-text-muted)] truncate">Select a file from the explorer</span>
                )}
              </div>

              <div className="flex items-center gap-1 shrink-0">
                {activeFileUnsaved && (
                  <>
                    <PanelHeaderButton onClick={onFileSave}>
                      <div className="i-ph:floppy-disk-duotone" />
                      Save
                    </PanelHeaderButton>
                    <PanelHeaderButton onClick={onFileReset}>
                      <div className="i-ph:clock-counter-clockwise-duotone" />
                      Reset
                    </PanelHeaderButton>
                  </>
                )}

                {onSyncFiles && (
                  <PanelHeaderButton onClick={onSyncFiles} disabled={Boolean(isSyncing)}>
                    <div className={isSyncing ? 'i-ph:spinner animate-spin' : 'i-ph:cloud-arrow-down'} />
                    <span>{isSyncing ? 'Syncing...' : 'Sync'}</span>
                  </PanelHeaderButton>
                )}

                <button
                  type="button"
                  onClick={() => workbenchStore.toggleTerminal()}
                  aria-label="Toggle terminal"
                  aria-pressed={showTerminal}
                  title="Toggle terminal (Ctrl+`)"
                  className={classNames(
                    'flex items-center gap-1 rounded-[var(--orix-radius-control)] px-2 py-1 text-xs border transition-colors focus-visible:outline-none focus-visible:shadow-[var(--orix-focus-ring)]',
                    showTerminal
                      ? 'border-[var(--orix-accent)] bg-[var(--orix-accent-soft)] text-[var(--orix-text)]'
                      : 'border-[var(--orix-border)] bg-transparent text-[var(--orix-text-muted)] hover:bg-[var(--orix-raised)] hover:text-[var(--orix-text)]',
                  )}
                >
                  <div className="i-ph:terminal-window text-sm" />
                  <span className="hidden sm:inline">Terminal</span>
                </button>
              </div>
            </div>
          </PanelHeader>

          <div className="h-full flex-1 overflow-hidden modern-scrollbar">
            <CodeMirrorEditor
              theme={theme}
              editable={!isStreaming && editorDocument !== undefined}
              settings={editorSettings}
              doc={editorDocument}
              autoFocusOnDocumentChange={!isMobile()}
              onScroll={onEditorScroll}
              onChange={onEditorChange}
              onSave={onFileSave}
            />
          </div>
        </Panel>
      </Group>
    );
  },
);
