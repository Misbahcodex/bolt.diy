import { useStore } from '@nanostores/react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import React, { useRef } from 'react';
import { toast } from 'react-toastify';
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
          <h1 className="text-[26px] sm:text-4xl font-bold tracking-tight leading-tight text-[#112031] dark:text-[#F8FFFE]">
            Let&apos;s build and prototype.
          </h1>
        </div>

        {/* AI Prompt Composer Container */}
        <div className="w-full bg-white dark:bg-[#152D35] rounded-xl border border-[#c7dcd8] dark:border-[#2B414B] shadow-[var(--orix-shadow-composer)] transition-all focus-within:border-[#345B63] dark:focus-within:border-[#7DB7B0] focus-within:ring-2 focus-within:ring-[#345B63]/20 dark:focus-within:ring-[#7DB7B0]/25 text-left overflow-hidden">
          {/* Uploaded File Previews */}
          {imageDataList.length > 0 && (
            <div className="flex flex-wrap gap-2 px-4 pt-3.5 pb-1">
              {imageDataList.map((data, idx) => (
                <div
                  key={idx}
                  className="relative group rounded-lg overflow-hidden border border-[#d4e5e2] dark:border-[#2B414B]"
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
              'w-full min-h-[92px] sm:min-h-[104px] px-4 pt-3.5 pb-2.5 bg-transparent text-[#112031] dark:text-[#F8FFFE] placeholder-[#6c8c92] dark:placeholder-[#7ea0a6] text-sm sm:text-[15px] outline-none resize-none leading-relaxed',
              creditsLocked && 'opacity-60 cursor-not-allowed',
            )}
          />

          {creditsLocked && (
            <div className="flex items-center justify-between gap-2 px-4 py-2 bg-amber-500/10 border-t border-amber-500/30 text-xs text-amber-800 dark:text-amber-200">
              <span className="flex items-center gap-1.5 font-medium">
                <div className="i-ph:lock text-sm" />0 credits remaining. Upgrade to continue generating.
              </span>
              <button
                type="button"
                onClick={() => openUpgradeModal('insufficient_credits')}
                className="px-2.5 py-1 rounded-md bg-[#345B63] text-[#F8FFFE] text-xs font-semibold hover:bg-[#29494f] transition-colors shrink-0"
              >
                Upgrade
              </button>
            </div>
          )}

          {/* Composer Bottom Toolbar */}
          <div className="flex items-center justify-between gap-2 px-3 py-2.5 border-t border-[#e6f1ef] dark:border-[#243d47] bg-[#f8fcfb] dark:bg-[#112031]/55">
            {/* Left Controls */}
            <div className="flex items-center gap-1.5 shrink-0">
              {/* Plus Menu: Upload image/file, Import folder, Import ZIP, Clone a repo */}
              <DropdownMenu.Root>
                <DropdownMenu.Trigger asChild>
                  <button
                    type="button"
                    className="inline-flex items-center justify-center w-8 h-8 rounded-lg border border-[#d4e5e2] dark:border-[#2B414B] bg-white dark:bg-[#152D35] text-[#345B63] dark:text-[#A9BBC2] hover:text-[#112031] dark:hover:text-[#F8FFFE] hover:border-[#345B63] dark:hover:border-[#7DB7B0] shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#345B63]/40 dark:focus-visible:ring-[#7DB7B0]/45"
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
                    className="z-[1000] min-w-[215px] rounded-xl p-1.5 bg-white dark:bg-[#152D35] border border-[#d4e5e2] dark:border-[#2B414B] shadow-[var(--orix-shadow-popover)] text-[#112031] dark:text-[#F8FFFE] animate-in fade-in-0 zoom-in-95"
                  >
                    <DropdownMenu.Item
                      onSelect={() => handleFileUpload?.()}
                      className="flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium cursor-pointer text-[#112031] dark:text-[#F8FFFE] hover:bg-[#f2f8f7] dark:hover:bg-[#1B303B] data-[highlighted]:bg-[#f2f8f7] dark:data-[highlighted]:bg-[#1B303B] outline-none transition-colors"
                    >
                      <div className="i-ph:image text-[15px] text-[#345B63] dark:text-[#7DB7B0] shrink-0" />
                      <span>Upload image or file</span>
                    </DropdownMenu.Item>

                    {importChat && (
                      <>
                        <DropdownMenu.Separator className="h-px bg-[#e6f1ef] dark:bg-[#2B414B] my-1" />

                        <DropdownMenu.Item
                          onSelect={() => triggerHiddenButton('Import Folder')}
                          className="flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium cursor-pointer text-[#112031] dark:text-[#F8FFFE] hover:bg-[#f2f8f7] dark:hover:bg-[#1B303B] data-[highlighted]:bg-[#f2f8f7] dark:data-[highlighted]:bg-[#1B303B] outline-none transition-colors"
                        >
                          <div className="i-ph:upload-simple text-[15px] text-[#345B63] dark:text-[#7DB7B0] shrink-0" />
                          <span>Import folder</span>
                        </DropdownMenu.Item>

                        <DropdownMenu.Item
                          onSelect={() => triggerHiddenButton('Import ZIP')}
                          className="flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium cursor-pointer text-[#112031] dark:text-[#F8FFFE] hover:bg-[#f2f8f7] dark:hover:bg-[#1B303B] data-[highlighted]:bg-[#f2f8f7] dark:data-[highlighted]:bg-[#1B303B] outline-none transition-colors"
                        >
                          <div className="i-ph:file-zip text-[15px] text-[#345B63] dark:text-[#7DB7B0] shrink-0" />
                          <span>Import ZIP</span>
                        </DropdownMenu.Item>

                        <DropdownMenu.Item
                          onSelect={() =>
                            triggerHiddenButton(
                              'Clone a repo',
                              'Workspace runtime is still initializing. Please try cloning again in a moment.',
                            )
                          }
                          className="flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium cursor-pointer text-[#112031] dark:text-[#F8FFFE] hover:bg-[#f2f8f7] dark:hover:bg-[#1B303B] data-[highlighted]:bg-[#f2f8f7] dark:data-[highlighted]:bg-[#1B303B] outline-none transition-colors"
                        >
                          <div className="i-ph:git-branch text-[15px] text-[#345B63] dark:text-[#7DB7B0] shrink-0" />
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
                    'inline-flex items-center justify-center gap-1.5 h-8 px-2.5 rounded-lg border text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#345B63]/40 dark:focus-visible:ring-[#7DB7B0]/45',
                    input.trim().length === 0 || enhancingPrompt
                      ? 'border-[#e6f1ef] dark:border-[#243d47] bg-transparent text-[#6c8c92] dark:text-[#6c8c92] cursor-not-allowed opacity-55'
                      : 'border-[#d4e5e2] dark:border-[#2B414B] bg-white dark:bg-[#152D35] text-[#112031] dark:text-[#F8FFFE] hover:border-[#345B63] dark:hover:border-[#7DB7B0] hover:bg-[#D4ECDD]/35 dark:hover:bg-[#1B303B] shadow-xs',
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
                  className="inline-flex items-center justify-center gap-1.5 h-8 px-2.5 rounded-lg border border-[#d4e5e2] dark:border-[#2B414B] bg-white dark:bg-[#152D35] text-[#112031] dark:text-[#F8FFFE] hover:border-[#345B63] dark:hover:border-[#7DB7B0] shadow-xs text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#345B63]/40 dark:focus-visible:ring-[#7DB7B0]/45"
                  title="Toggle Agent / Discuss Mode"
                >
                  <div className={classNames('text-[15px] text-[#345B63] dark:text-[#7DB7B0]', modeState.icon)} />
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
                  className="!w-8 !h-8 !p-0 justify-center rounded-lg border border-[#d4e5e2] dark:border-[#2B414B] !bg-white dark:!bg-[#152D35] !text-[#345B63] dark:!text-[#A9BBC2] hover:!text-[#112031] dark:hover:!text-[#F8FFFE] hover:border-[#345B63] dark:hover:border-[#7DB7B0] shadow-xs"
                />
              )}
            </div>

            {/* Right Controls: Send / Run Button */}
            <div className="flex items-center gap-2 shrink-0">
              <span className="hidden md:inline text-[11px] text-[#6c8c92] dark:text-[#8eaab0] font-mono">Enter ↵</span>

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
                  'inline-flex items-center justify-center gap-1.5 h-8 px-3.5 rounded-lg text-xs font-semibold tracking-wide transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#345B63]/40 dark:focus-visible:ring-[#7DB7B0]/45',
                  isStreaming
                    ? 'bg-red-600 hover:bg-red-700 text-white shadow-sm'
                    : !creditsLocked && (input.trim().length > 0 || uploadedFiles.length > 0)
                      ? 'orix-btn-primary'
                      : 'bg-[#e4efed] dark:bg-[#1c343e] text-[#5c7d83] dark:text-[#7c9ca1] border border-[#d4e5e2] dark:border-[#2B414B] cursor-not-allowed',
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
