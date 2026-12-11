import { useStore } from '@nanostores/react';
import * as Popover from '@radix-ui/react-popover';
import { diffLines, type Change } from 'diff';
import { memo, useCallback, useEffect, useState, useMemo, useRef, lazy, Suspense } from 'react';
import { Group, Panel, Separator } from 'react-resizable-panels';
import { toast } from 'react-toastify';
import { EditorPanel } from './EditorPanel';
import type { ElementInfo } from './Inspector';
import { DEFAULT_TERMINAL_SIZE, TerminalTabs } from './terminal/TerminalTabs';

import {
  type OnChangeCallback as OnEditorChange,
  type OnScrollCallback as OnEditorScroll,
} from '~/components/editor/codemirror/CodeMirrorEditor';
import { usePreviewStore } from '~/lib/stores/previews';
import { workbenchStore, type WorkbenchViewType } from '~/lib/stores/workbench';
import type { FileHistory } from '~/types/actions';
import { classNames } from '~/utils/classNames';
import { debounce } from '~/utils/debounce';

// Lazy load heavy components for better initial load performance
const DiffView = lazy(() => import('./DiffView').then((m) => ({ default: m.DiffView })));
const Preview = lazy(() => import('./Preview').then((m) => ({ default: m.Preview })));
import { getLanguageFromExtension } from '~/utils/getLanguageFromExtension';
import { renderLogger } from '~/utils/logger';

interface WorkspaceProps {
  chatStarted?: boolean;
  isStreaming?: boolean;
  metadata?: {
    gitUrl?: string;
  };
  updateChatMestaData?: (metadata: any) => void;
  selectedElement?: ElementInfo | null;
  setSelectedElement?: (element: ElementInfo | null) => void;
  exportChat?: () => void;
}

const FileModifiedDropdown = memo(
  ({
    fileHistory,
    onSelectFile,
  }: {
    fileHistory: Record<string, FileHistory>;
    onSelectFile: (filePath: string) => void;
  }) => {
    const modifiedFiles = Object.entries(fileHistory);
    const hasChanges = modifiedFiles.length > 0;
    const [searchQuery, setSearchQuery] = useState('');
    const [debouncedQuery, setDebouncedQuery] = useState('');

    // Debounce search to improve performance
    const debouncedSetQuery = useMemo(() => debounce((query: string) => setDebouncedQuery(query), 300), []);

    useEffect(() => {
      debouncedSetQuery(searchQuery);
    }, [searchQuery, debouncedSetQuery]);

    const filteredFiles = useMemo(() => {
      if (!debouncedQuery) {
        return modifiedFiles;
      }

      const query = debouncedQuery.toLowerCase();

      return modifiedFiles.filter(([filePath]) => filePath.toLowerCase().includes(query));
    }, [modifiedFiles, debouncedQuery]);

    return (
      <div className="flex items-center gap-2">
        <Popover.Root>
          <Popover.Trigger asChild>
            <button className="flex items-center gap-2 px-3 py-1.5 text-sm rounded-lg bg-bolt-elements-background-depth-2 hover:bg-bolt-elements-background-depth-3 transition-colors text-bolt-elements-item-contentDefault">
              <span>File Changes</span>
              {hasChanges && (
                <span className="w-5 h-5 rounded-full bg-accent-500/20 text-accent-500 text-xs flex items-center justify-center border border-accent-500/30">
                  {modifiedFiles.length}
                </span>
              )}
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              align="end"
              sideOffset={8}
              className="z-50 w-80 rounded-xl bg-bolt-elements-background-depth-2 shadow-xl border border-bolt-elements-borderColor outline-none"
            >
              <div className="p-2">
                <div className="relative mx-2 mb-2">
                  <input
                    type="text"
                    placeholder="Search files..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full pl-8 pr-3 py-1.5 text-sm rounded-lg bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor focus:outline-none focus:ring-2 focus:ring-blue-500/50"
                  />
                  <div className="absolute left-2 top-1/2 -translate-y-1/2 text-bolt-elements-textTertiary">
                    <div className="i-ph:magnifying-glass" />
                  </div>
                </div>

                <div className="max-h-60 overflow-y-auto">
                  {filteredFiles.length > 0 ? (
                    filteredFiles.map(([filePath, history]) => {
                      const extension = filePath.split('.').pop() || '';
                      const language = getLanguageFromExtension(extension);

                      return (
                        <button
                          key={filePath}
                          onClick={() => onSelectFile(filePath)}
                          className="w-full px-3 py-2 text-left rounded-md hover:bg-bolt-elements-background-depth-1 transition-colors group bg-transparent"
                        >
                          <div className="flex items-center gap-2">
                            <div className="shrink-0 w-5 h-5 text-bolt-elements-textTertiary">
                              {['typescript', 'javascript', 'jsx', 'tsx'].includes(language) && (
                                <div className="i-ph:file-js" />
                              )}
                              {['css', 'scss', 'less'].includes(language) && <div className="i-ph:paint-brush" />}
                              {language === 'html' && <div className="i-ph:code" />}
                              {language === 'json' && <div className="i-ph:brackets-curly" />}
                              {language === 'python' && <div className="i-ph:file-text" />}
                              {language === 'markdown' && <div className="i-ph:article" />}
                              {['yaml', 'yml'].includes(language) && <div className="i-ph:file-text" />}
                              {language === 'sql' && <div className="i-ph:database" />}
                              {language === 'dockerfile' && <div className="i-ph:cube" />}
                              {language === 'shell' && <div className="i-ph:terminal" />}
                              {![
                                'typescript',
                                'javascript',
                                'css',
                                'html',
                                'json',
                                'python',
                                'markdown',
                                'yaml',
                                'yml',
                                'sql',
                                'dockerfile',
                                'shell',
                                'jsx',
                                'tsx',
                                'scss',
                                'less',
                              ].includes(language) && <div className="i-ph:file-text" />}
                            </div>
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex flex-col min-w-0">
                                  <span className="truncate text-sm font-medium text-bolt-elements-textPrimary">
                                    {filePath.split('/').pop()}
                                  </span>
                                  <span className="truncate text-xs text-bolt-elements-textTertiary">{filePath}</span>
                                </div>
                                {(() => {
                                  // Calculate diff stats
                                  const { additions, deletions } = (() => {
                                    if (!history.originalContent) {
                                      return { additions: 0, deletions: 0 };
                                    }

                                    const normalizedOriginal = history.originalContent.replace(/\r\n/g, '\n');

                                    const normalizedCurrent =
                                      history.versions[history.versions.length - 1]?.content.replace(/\r\n/g, '\n') ||
                                      '';

                                    if (normalizedOriginal === normalizedCurrent) {
                                      return { additions: 0, deletions: 0 };
                                    }

                                    const changes = diffLines(normalizedOriginal, normalizedCurrent, {
                                      newlineIsToken: false,
                                      ignoreWhitespace: true,
                                    });

                                    return changes.reduce(
                                      (acc: { additions: number; deletions: number }, change: Change) => {
                                        if (change.added) {
                                          acc.additions += change.value.split('\n').length;
                                        }

                                        if (change.removed) {
                                          acc.deletions += change.value.split('\n').length;
                                        }

                                        return acc;
                                      },
                                      { additions: 0, deletions: 0 },
                                    );
                                  })();

                                  const showStats = additions > 0 || deletions > 0;

                                  return (
                                    showStats && (
                                      <div className="flex items-center gap-1 text-xs shrink-0">
                                        {additions > 0 && <span className="text-green-500">+{additions}</span>}
                                        {deletions > 0 && <span className="text-red-500">-{deletions}</span>}
                                      </div>
                                    )
                                  );
                                })()}
                              </div>
                            </div>
                          </div>
                        </button>
                      );
                    })
                  ) : (
                    <div className="flex flex-col items-center justify-center p-4 text-center">
                      <div className="w-12 h-12 mb-2 text-bolt-elements-textTertiary">
                        <div className="i-ph:file-dashed" />
                      </div>
                      <p className="text-sm font-medium text-bolt-elements-textPrimary">
                        {searchQuery ? 'No matching files' : 'No modified files'}
                      </p>
                      <p className="text-xs text-bolt-elements-textTertiary mt-1">
                        {searchQuery ? 'Try another search' : 'Changes will appear here as you edit'}
                      </p>
                    </div>
                  )}
                </div>
              </div>

              {hasChanges && (
                <div className="border-t border-bolt-elements-borderColor p-2">
                  <button
                    onClick={() => {
                      navigator.clipboard.writeText(filteredFiles.map(([filePath]) => filePath).join('\n'));
                      toast('File list copied to clipboard', {
                        icon: <div className="i-ph:check-circle text-accent-500" />,
                      });
                    }}
                    className="w-full flex items-center justify-center gap-2 px-3 py-1.5 text-sm rounded-lg bg-bolt-elements-background-depth-1 hover:bg-bolt-elements-background-depth-3 transition-colors text-bolt-elements-textTertiary hover:text-bolt-elements-textPrimary"
                  >
                    Copy File List
                  </button>
                </div>
              )}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </div>
    );
  },
);

export const Workbench = memo(
  ({
    chatStarted,
    isStreaming,
    metadata: _metadata,
    updateChatMestaData: _updateChatMestaData,
    selectedElement,
    setSelectedElement,
    exportChat: _exportChat,
  }: WorkspaceProps) => {
    renderLogger.trace('Workbench');

    const [fileHistory, setFileHistory] = useState<Record<string, FileHistory>>({});

    // const modifiedFiles = Array.from(useStore(workbenchStore.unsavedFiles).keys());

    const previews = useStore(workbenchStore.previews);
    const hasReadyPreview = useMemo(() => previews.some((preview) => preview.ready), [previews]);

    const showWorkbench = useStore(workbenchStore.showWorkbench);
    const selectedFile = useStore(workbenchStore.selectedFile);
    const currentDocument = useStore(workbenchStore.currentDocument);
    const unsavedFiles = useStore(workbenchStore.unsavedFiles);
    const files = useStore(workbenchStore.files);
    const selectedView = useStore(workbenchStore.currentView);
    const showTerminal = useStore(workbenchStore.showTerminal);
    const userSelectedView = useStore(workbenchStore.userSelectedView);

    const [isSyncing, setIsSyncing] = useState(false);
    const [loadedViews, setLoadedViews] = useState<Set<WorkbenchViewType>>(() => new Set(['code']));
    const previousHasReadyPreviewRef = useRef(hasReadyPreview);

    const hasProjectContent = useMemo(
      () => Object.values(files ?? {}).some((entry) => entry?.type === 'file') || previews.length > 0,
      [files, previews.length],
    );

    const setSelectedView = useCallback((view: WorkbenchViewType) => {
      workbenchStore.selectWorkbenchView(view, { userInitiated: true });
    }, []);

    // Auto-switch to preview when it first becomes ready AND user hasn't explicitly chosen a view this turn
    useEffect(() => {
      const previewJustBecameReady = hasReadyPreview && !previousHasReadyPreviewRef.current;
      previousHasReadyPreviewRef.current = hasReadyPreview;

      if (previewJustBecameReady && !userSelectedView) {
        workbenchStore.selectWorkbenchView('preview');
      }
    }, [hasReadyPreview, userSelectedView]);

    /*
     * If the user explicitly chose a non-preview view but the system switched to preview,
     * restore the user's preference
     */
    useEffect(() => {
      if (!userSelectedView || userSelectedView === 'preview' || selectedView !== 'preview') {
        return;
      }

      workbenchStore.currentView.set(userSelectedView);
    }, [selectedView, userSelectedView]);

    // Track which views have been loaded for lazy rendering
    useEffect(() => {
      setLoadedViews((current) => {
        if (current.has(selectedView)) {
          return current;
        }

        const next = new Set(current);
        next.add(selectedView);

        return next;
      });
    }, [selectedView]);

    useEffect(() => {
      workbenchStore.setDocuments(files);
    }, [files]);

    const onEditorChange = useCallback<OnEditorChange>((update) => {
      workbenchStore.setCurrentDocumentContent(update.content);
    }, []);

    const onEditorScroll = useCallback<OnEditorScroll>((position) => {
      workbenchStore.setCurrentDocumentScrollPosition(position);
    }, []);

    const onFileSelect = useCallback((filePath: string | undefined) => {
      workbenchStore.setSelectedFile(filePath);
    }, []);

    const onFileSave = useCallback(() => {
      workbenchStore
        .saveCurrentDocument()
        .then(() => {
          // Explicitly refresh all previews after a file save
          const previewStore = usePreviewStore();
          previewStore.refreshAllPreviews();
        })
        .catch(() => {
          toast.error('Failed to update file content');
        });
    }, []);

    const onFileReset = useCallback(() => {
      workbenchStore.resetCurrentDocument();
    }, []);

    const handleSelectFile = useCallback(
      (filePath: string) => {
        workbenchStore.setSelectedFile(filePath);
        setSelectedView('diff');
      },
      [setSelectedView],
    );

    const handleSyncFiles = useCallback(async () => {
      setIsSyncing(true);

      try {
        const directoryHandle = await window.showDirectoryPicker();
        await workbenchStore.syncFiles(directoryHandle);
        toast.success('Files synced successfully');
      } catch (error) {
        console.error('Error syncing files:', error);
        toast.error('Failed to sync files');
      } finally {
        setIsSyncing(false);
      }
    }, []);

    return (
      chatStarted && (
        <section
          aria-label="Workbench"
          className={classNames(
            'h-full w-full flex flex-col bg-[var(--orix-bg)] min-w-0 overflow-hidden',
            !showWorkbench && 'hidden',
          )}
        >
          {!hasProjectContent ? (
            <div className="flex flex-1 flex-col items-center justify-center p-6 text-center bg-[var(--orix-bg)]">
              <div className="max-w-xs rounded-[var(--orix-radius-panel)] border border-[var(--orix-border)] bg-[var(--orix-panel)] px-5 py-4">
                <div className="i-ph:browser text-xl text-[var(--orix-text-muted)] mx-auto mb-2" />
                <p className="text-sm font-medium text-[var(--orix-text)]">Workspace preview</p>
                <p className="mt-1 text-xs text-[var(--orix-text-muted)]">
                  Your live preview and project files appear here once generation starts.
                </p>
              </div>
            </div>
          ) : (
            <div className="flex flex-1 flex-col min-h-0 overflow-hidden">
              {selectedView === 'diff' && (
                <div className="flex items-center justify-between px-3 py-1.5 border-b border-[var(--orix-border)] bg-[var(--orix-panel)] shrink-0">
                  <FileModifiedDropdown fileHistory={fileHistory} onSelectFile={handleSelectFile} />
                </div>
              )}

              <div className="relative flex-1 min-h-0 overflow-hidden">
                <div className={selectedView === 'code' ? 'h-full w-full' : 'hidden'}>
                  <Group orientation="vertical" className="h-full min-h-0">
                    <Panel defaultSize={showTerminal ? 100 - DEFAULT_TERMINAL_SIZE : '100%'} minSize={20}>
                      <EditorPanel
                        editorDocument={currentDocument}
                        isStreaming={isStreaming}
                        selectedFile={selectedFile}
                        files={files}
                        unsavedFiles={unsavedFiles}
                        fileHistory={fileHistory}
                        onFileSelect={onFileSelect}
                        onEditorScroll={onEditorScroll}
                        onEditorChange={onEditorChange}
                        onFileSave={onFileSave}
                        onFileReset={onFileReset}
                        onSyncFiles={handleSyncFiles}
                        isSyncing={isSyncing}
                      />
                    </Panel>
                    <Separator />
                    <TerminalTabs />
                  </Group>
                </div>

                {loadedViews.has('diff') && (
                  <div className={selectedView === 'diff' ? 'h-full w-full' : 'hidden'}>
                    <Suspense
                      fallback={
                        <div className="flex items-center justify-center h-full">
                          <div className="i-ph:spinner animate-spin text-2xl text-[var(--orix-text-muted)]" />
                        </div>
                      }
                    >
                      <DiffView fileHistory={fileHistory} setFileHistory={setFileHistory} />
                    </Suspense>
                  </div>
                )}

                {loadedViews.has('preview') && (
                  <div className={selectedView === 'preview' ? 'h-full w-full' : 'hidden'}>
                    <Suspense
                      fallback={
                        <div className="flex items-center justify-center h-full">
                          <div className="i-ph:spinner animate-spin text-2xl text-[var(--orix-text-muted)]" />
                        </div>
                      }
                    >
                      <Preview selectedElement={selectedElement} setSelectedElement={setSelectedElement} />
                    </Suspense>
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      )
    );
  },
);
