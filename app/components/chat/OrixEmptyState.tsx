import { useStore } from '@nanostores/react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import React, { useRef } from 'react';
import { toast } from 'react-toastify';
import { DiscussModeNotice } from './DiscussModeNotice';
import GitCloneButton from './GitCloneButton';
import { ImportFolderButton } from './ImportFolderButton';
import { ImportZipButton } from './ImportZipButton';
import { SpeechRecognitionButton } from './SpeechRecognition';
import { ToolAccessMenu } from './ToolAccessMenu';
import { resolveModeState } from '~/lib/common/agentMode';
import { creditsStore, isCreditsExhausted, openUpgradeModal } from '~/lib/stores/credits';
import { classNames } from '~/utils/classNames';

interface OrixEmptyStateProps {
  input: string;
  onInputChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => void;
  onSendMessage: (event: React.UIEvent, messageInput?: string) => void;
  isStreaming?: boolean;
  onStop?: () => void;
  textareaRef?: React.RefObject<HTMLTextAreaElement | null>;
  uploadedFiles?: File[];
  setUploadedFiles?: (files: File[]) => void;
  imageDataList?: string[];
  setImageDataList?: (dataList: string[]) => void;
  handleFileUpload?: () => void;
  enhancingPrompt?: boolean;
  enhancePrompt?: () => void;
  isListening?: boolean;
  startListening?: () => void;
  stopListening?: () => void;
  agentMode?: boolean;
  setAgentMode?: (enabled: boolean) => void;
  chatMode?: 'discuss' | 'build';
  setChatMode?: (mode: 'discuss' | 'build') => void;
  importChat?: (description: string, messages: any[]) => Promise<void>;
  onSelectSuggestion?: (promptText: string) => void;
}

export const OrixEmptyState: React.FC<OrixEmptyStateProps> = ({
  input,
  onInputChange,
  onSendMessage,
  isStreaming = false,
  onStop,
  textareaRef,
  uploadedFiles = [],
  setUploadedFiles,
  imageDataList = [],
  setImageDataList,
  handleFileUpload,
  enhancingPrompt,
  enhancePrompt,
  isListening = false,
  startListening,
  stopListening,
  agentMode,
  setAgentMode,
  chatMode,
  setChatMode,
  importChat,
}) => {
  const effectiveAgentMode = agentMode !== undefined ? agentMode : chatMode !== 'discuss';
  const modeState = resolveModeState(effectiveAgentMode);
  const localTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const activeTextareaRef = textareaRef || localTextareaRef;
  const importTriggersRef = useRef<HTMLDivElement | null>(null);
  const creditsState = useStore(creditsStore);
  const creditsLocked = isCreditsExhausted(creditsState);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();

      if (creditsLocked) {
        openUpgradeModal('insufficient_credits');
        return;
      }

      if (isStreaming) {
        onStop?.();
      } else if (input.trim().length > 0 || uploadedFiles.length > 0) {
        onSendMessage(e);
      }
    }
  };

  const triggerHiddenButton = (title: string, fallbackMessage?: string) => {
    const button = importTriggersRef.current?.querySelector<HTMLButtonElement>(`button[title="${title}"]`);

    if (!button) {
      return;
    }

    if (button.disabled) {
      if (fallbackMessage) {
        toast.info(fallbackMessage);
      }

      return;
    }

    button.click();
  };

  return (
    <div className="w-full flex-1 flex flex-col items-center px-4 py-8 sm:py-12 orix-dotted-canvas overflow-y-auto overflow-x-hidden orix-scrollbar">
      <div id="intro" className="w-full max-w-2xl mx-auto my-auto flex flex-col items-center text-center">
        {/* Concise Heading */}
        <div className="mb-5 sm:mb-6 flex flex-col items-center">
          <h1 className="text-[26px] sm:text-4xl font-bold tracking-tight leading-tight text-[var(--orix-text)]">
            Let&apos;s build and prototype.
          </h1>
        </div>

        {/* Discuss mode inline notice directly above composer */}
        {!modeState.agentMode && (
          <DiscussModeNotice
            onSwitchToAgent={() => {
              setChatMode?.(resolveModeState(true).chatMode);
              setAgentMode?.(true);
            }}
          />
        )}

        {/* AI Prompt Composer Container */}
        <div className="w-full bg-[var(--orix-panel)] rounded-[var(--orix-radius-dialog)] border border-[var(--orix-border)] shadow-[var(--orix-shadow-composer)] transition-all focus-within:border-[var(--orix-accent)] focus-within:ring-2 focus-within:ring-[var(--orix-accent-soft)] text-left overflow-hidden">
          {/* Uploaded File Previews */}
          {imageDataList.length > 0 && (
            <div className="flex flex-wrap gap-2 px-4 pt-3.5 pb-1">
              {imageDataList.map((data, idx) => (
                <div
                  key={idx}
                  className="relative group rounded-[var(--orix-radius-control)] overflow-hidden border border-[var(--orix-border)]"
                >
                  <img src={data} alt="attachment" className="w-14 h-14 object-cover" />
                  <button
                    type="button"
                    onClick={() => {
                      const nextImages = [...imageDataList];
                      nextImages.splice(idx, 1);
                      setImageDataList?.(nextImages);

                      const nextFiles = [...uploadedFiles];
                      nextFiles.splice(idx, 1);
                      setUploadedFiles?.(nextFiles);
                    }}
                    className="absolute top-0.5 right-0.5 p-0.5 rounded-full bg-black/60 text-white hover:bg-black/80 transition-colors"
                    aria-label="Remove attachment"
                  >
                    <div className="i-ph:x text-xs" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Multiline Textarea */}
          <textarea
            ref={activeTextareaRef}
            value={input}
            onChange={onInputChange}
            onKeyDown={handleKeyDown}
            disabled={creditsLocked}
            placeholder={
              creditsLocked ? '0 credits remaining — upgrade to continue building.' : 'Build a web app that...'
            }
            rows={3}
            className={classNames(
              'w-full min-h-[92px] sm:min-h-[104px] px-4 pt-3.5 pb-2.5 bg-transparent text-[var(--orix-text)] placeholder-[var(--orix-text-muted)] text-sm sm:text-[15px] outline-none resize-none leading-relaxed',
              creditsLocked && 'opacity-60 cursor-not-allowed',
            )}
          />

          {creditsLocked && (
            <div className="flex items-center justify-between gap-2 px-4 py-2 bg-[var(--orix-warning-soft)] border-t border-[var(--orix-warning)]/30 text-xs text-[var(--orix-warning)]">
              <span className="flex items-center gap-1.5 font-medium">
                <div className="i-ph:lock text-sm" />0 credits remaining. Upgrade to continue generating.
              </span>
              <button
                type="button"
                onClick={() => openUpgradeModal('insufficient_credits')}
                className="px-2.5 py-1 rounded-[var(--orix-radius-control)] bg-[var(--orix-accent)] text-[var(--orix-on-accent)] text-xs font-semibold hover:bg-[var(--orix-accent-hover)] transition-colors shrink-0"
              >
                Upgrade
              </button>
            </div>
          )}

          {/* Composer Bottom Toolbar */}
          <div className="flex items-center justify-between gap-2 px-3 py-2.5 border-t border-[var(--orix-border)] bg-[var(--orix-bg)]/60">
            {/* Left Controls */}
            <div className="flex items-center gap-1.5 shrink-0">
              {/* Plus Menu: Upload image/file, Import folder, Import ZIP, Clone a repo */}
              <DropdownMenu.Root>
                <DropdownMenu.Trigger asChild>
                  <button
                    type="button"
                    className="inline-flex items-center justify-center w-8 h-8 rounded-[var(--orix-radius-control)] border border-[var(--orix-border)] bg-[var(--orix-panel)] text-[var(--orix-text-muted)] hover:text-[var(--orix-text)] hover:border-[var(--orix-accent)] shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--orix-accent)]"
                    title="Attach file or import project"
                    aria-label="Attach file or import project"
                  >
                    <div className="i-ph:plus text-[15px]" />
                  </button>
                </DropdownMenu.Trigger>

                <DropdownMenu.Portal>
                  <DropdownMenu.Content
                    side="bottom"
                    align="start"
                    sideOffset={6}
                    className="z-[1000] min-w-[215px] rounded-[var(--orix-radius-panel)] p-1.5 bg-[var(--orix-panel)] border border-[var(--orix-border)] shadow-[var(--orix-shadow-popover)] text-[var(--orix-text)] animate-in fade-in-0 zoom-in-95"
                  >
                    <DropdownMenu.Item
                      onSelect={() => handleFileUpload?.()}
                      className="flex items-center gap-2.5 px-3 py-2 rounded-[var(--orix-radius-control)] text-xs font-medium cursor-pointer text-[var(--orix-text)] hover:bg-[var(--orix-raised)] data-[highlighted]:bg-[var(--orix-raised)] outline-none transition-colors"
                    >
                      <div className="i-ph:image text-[15px] text-[var(--orix-accent)] shrink-0" />
                      <span>Upload image or file</span>
                    </DropdownMenu.Item>

                    {importChat && (
                      <>
                        <DropdownMenu.Separator className="h-px bg-[var(--orix-border)] my-1" />

                        <DropdownMenu.Item
                          onSelect={() => triggerHiddenButton('Import Folder')}
                          className="flex items-center gap-2.5 px-3 py-2 rounded-[var(--orix-radius-control)] text-xs font-medium cursor-pointer text-[var(--orix-text)] hover:bg-[var(--orix-raised)] data-[highlighted]:bg-[var(--orix-raised)] outline-none transition-colors"
                        >
                          <div className="i-ph:upload-simple text-[15px] text-[var(--orix-accent)] shrink-0" />
                          <span>Import folder</span>
                        </DropdownMenu.Item>

                        <DropdownMenu.Item
                          onSelect={() => triggerHiddenButton('Import ZIP')}
                          className="flex items-center gap-2.5 px-3 py-2 rounded-[var(--orix-radius-control)] text-xs font-medium cursor-pointer text-[var(--orix-text)] hover:bg-[var(--orix-raised)] data-[highlighted]:bg-[var(--orix-raised)] outline-none transition-colors"
                        >
                          <div className="i-ph:file-zip text-[15px] text-[var(--orix-accent)] shrink-0" />
                          <span>Import ZIP</span>
                        </DropdownMenu.Item>

                        <DropdownMenu.Item
                          onSelect={() =>
                            triggerHiddenButton(
                              'Clone a repo',
                              'Workspace runtime is still initializing. Please try cloning again in a moment.',
                            )
                          }
                          className="flex items-center gap-2.5 px-3 py-2 rounded-[var(--orix-radius-control)] text-xs font-medium cursor-pointer text-[var(--orix-text)] hover:bg-[var(--orix-raised)] data-[highlighted]:bg-[var(--orix-raised)] outline-none transition-colors"
                        >
                          <div className="i-ph:git-branch text-[15px] text-[var(--orix-accent)] shrink-0" />
                          <span>Clone a repo</span>
                        </DropdownMenu.Item>
                      </>
                    )}
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>

              {/* Enhance Prompt Button */}
              {enhancePrompt && (
                <button
                  type="button"
                  onClick={enhancePrompt}
                  disabled={input.trim().length === 0 || enhancingPrompt}
                  className={classNames(
                    'inline-flex items-center justify-center gap-1.5 h-8 px-2.5 rounded-[var(--orix-radius-control)] border text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--orix-accent)]',
                    input.trim().length === 0 || enhancingPrompt
                      ? 'border-[var(--orix-border)] bg-transparent text-[var(--orix-text-muted)] cursor-not-allowed opacity-55'
                      : 'border-[var(--orix-border)] bg-[var(--orix-panel)] text-[var(--orix-text)] hover:border-[var(--orix-accent)] hover:bg-[var(--orix-raised)] shadow-xs',
                  )}
                  title="Enhance prompt with AI"
                >
                  <div
                    className={classNames(
                      'text-[15px]',
                      enhancingPrompt ? 'i-svg-spinners:ring-resize' : 'i-ph:sparkle',
                    )}
                  />
                  <span className="hidden sm:inline">Enhance</span>
                </button>
              )}

              {/* Mode Toggle (Agent / Discuss) */}
              {setAgentMode && (
                <button
                  type="button"
                  onClick={() => {
                    const nextAgentMode = !modeState.agentMode;

                    setChatMode?.(resolveModeState(nextAgentMode).chatMode);
                    setAgentMode(nextAgentMode);
                  }}
                  className="inline-flex items-center justify-center gap-1.5 h-8 px-2.5 rounded-[var(--orix-radius-control)] border border-[var(--orix-border)] bg-[var(--orix-panel)] text-[var(--orix-text)] hover:border-[var(--orix-accent)] shadow-xs text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--orix-accent)]"
                  title="Toggle Agent / Discuss Mode"
                >
                  <div className={classNames('text-[15px] text-[var(--orix-accent)]', modeState.icon)} />
                  <span className="capitalize">{modeState.label}</span>
                </button>
              )}

              <ToolAccessMenu />

              {/* Speech Recognition */}
              {startListening && stopListening && (
                <SpeechRecognitionButton
                  isListening={isListening}
                  onStart={startListening}
                  onStop={stopListening}
                  disabled={isStreaming}
                  iconClassName="text-[15px]"
                  className="!w-8 !h-8 !p-0 justify-center rounded-[var(--orix-radius-control)] border border-[var(--orix-border)] !bg-[var(--orix-panel)] !text-[var(--orix-text-muted)] hover:!text-[var(--orix-text)] hover:border-[var(--orix-accent)] shadow-xs"
                />
              )}
            </div>

            {/* Right Controls: Send / Run Button */}
            <div className="flex items-center gap-2 shrink-0">
              <span className="hidden md:inline text-[11px] text-[var(--orix-text-muted)] font-mono">Enter ↵</span>

              <button
                type="button"
                onClick={(e) => {
                  if (creditsLocked) {
                    openUpgradeModal('insufficient_credits');
                    return;
                  }

                  if (isStreaming) {
                    onStop?.();
                  } else if (input.trim().length > 0 || uploadedFiles.length > 0) {
                    onSendMessage(e);
                  }
                }}
                disabled={creditsLocked || (!isStreaming && input.trim().length === 0 && uploadedFiles.length === 0)}
                className={classNames(
                  'inline-flex items-center justify-center gap-1.5 h-8 px-3.5 rounded-[var(--orix-radius-control)] text-xs font-semibold tracking-wide transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--orix-accent)]',
                  isStreaming
                    ? 'bg-[var(--orix-error)] text-[var(--orix-on-accent)] shadow-sm'
                    : !creditsLocked && (input.trim().length > 0 || uploadedFiles.length > 0)
                      ? 'orix-btn-primary'
                      : 'bg-[var(--orix-raised)] text-[var(--orix-text-muted)] border border-[var(--orix-border)] cursor-not-allowed',
                )}
                title={isStreaming ? 'Stop generation' : 'Run prompt'}
              >
                {isStreaming ? (
                  <>
                    <div className="i-ph:stop text-[13px]" />
                    <span>Stop</span>
                  </>
                ) : (
                  <>
                    <span>Run</span>
                    <div className="i-ph:arrow-up-right text-[13px]" />
                  </>
                )}
              </button>
            </div>
          </div>
        </div>

        {/* Mounted Import Handlers & Modals (triggered via the + dropdown menu; surface below prompt stays clean) */}
        {importChat && (
          <div ref={importTriggersRef}>
            <ImportFolderButton importChat={importChat} className="!hidden" />
            <ImportZipButton importChat={importChat} className="!hidden" />
            <GitCloneButton importChat={importChat} className="!hidden" />
          </div>
        )}
      </div>
    </div>
  );
};
