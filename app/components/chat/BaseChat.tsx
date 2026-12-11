import { useStore } from '@nanostores/react';
import * as Tooltip from '@radix-ui/react-tooltip';
import type { UIMessage } from 'ai';
import React, { lazy, Suspense, type RefCallback, useCallback, useEffect, useState } from 'react';
import { ClientOnly } from 'remix-utils/client-only';
import { getApiKeysFromCookies } from './APIKeyManager';
import styles from './BaseChat.module.scss';
import ChatAlert from './ChatAlert';
import { ChatBox } from './ChatBox';
import LlmErrorAlert from './LLMApiAlert';
import { Messages, type DisplayMessage } from './Messages.client';
import ProgressCompilation from './ProgressCompilation';
import { ToolApprovalTray } from './ToolApprovalTray';
import { UpgradeModal } from './UpgradeModal';
import { OrixEmptyState } from '~/components/chat/OrixEmptyState';
import DeployChatAlert from '~/components/deploy/DeployAlert';
import { OrixHeader } from '~/components/header/OrixHeader';
import { OrixSidebar, type OrixNavSection } from '~/components/sidebar/OrixSidebar';
import type { ElementInfo } from '~/components/workbench/Inspector';
import { WorkbenchReopenButton } from '~/components/workbench/WorkbenchReopenButton';
import { WorkspaceStatusBar } from '~/components/workbench/WorkspaceStatusBar';
import {
  CHAT_WIDTH_STEP_PX,
  clampChatPanelWidth,
  DEFAULT_CHAT_PANEL_WIDTH,
  MAX_CHAT_PANEL_WIDTH,
  MIN_CHAT_PANEL_WIDTH,
  readStoredChatPanelWidth,
  readStoredSidebarCollapsed,
  SIDEBAR_EXPANDED_WIDTH_PX,
  SIDEBAR_RAIL_WIDTH_PX,
  writeStoredChatPanelWidth,
  writeStoredSidebarCollapsed,
} from '~/components/workbench/workspaceShell';
import { isManagedAiUiEnabled } from '~/lib/ai/managed-mode';
import { API_KEYS_UPDATED_EVENT, type ApiKeysUpdatedDetail } from '~/lib/api/apiKeys';
import { removeSecureCookie, setSecureCookie } from '~/lib/api/secure-cookies';

const LazyWorkbench = lazy(() =>
  import('~/components/workbench/Workbench.client').then((m) => ({ default: m.Workbench })),
);
import { StickToBottom, useStickToBottomContext } from '~/lib/hooks';
import type { ModelInfo } from '~/lib/modules/llm/types';
import { getProjectProcessSnapshot, type ProjectProcessSnapshot } from '~/lib/runtime/projectMcp';
import { expoUrlAtom } from '~/lib/stores/qrCodeStore';
import { workbenchStore } from '~/lib/stores/workbench';
import type { ActionAlert, DeployAlert, LlmErrorAlertType } from '~/types/actions';
import type { ProgressAnnotation } from '~/types/context';
import type { DesignScheme } from '~/types/design-scheme';
import type { ProviderInfo } from '~/types/model';
import { classNames } from '~/utils/classNames';
import { PROVIDER_LIST } from '~/utils/constants';

const TEXTAREA_MIN_HEIGHT = 76;

interface BaseChatProps {
  textareaRef?: React.RefObject<HTMLTextAreaElement | null> | undefined;
  messageRef?: RefCallback<HTMLDivElement> | undefined;
  scrollRef?: RefCallback<HTMLDivElement> | undefined;
  showChat?: boolean;
  chatStarted?: boolean;
  isStreaming?: boolean;
  onStreamingChange?: (streaming: boolean) => void;
  messages?: DisplayMessage[];
  archivedMessages?: UIMessage[];
  description?: string;
  enhancingPrompt?: boolean;
  promptEnhanced?: boolean;
  input?: string;
  model?: string;
  setModel?: (model: string) => void;
  provider?: ProviderInfo;
  setProvider?: (provider: ProviderInfo) => void;
  providerList?: ProviderInfo[];
  handleStop?: () => void;
  sendMessage?: (event: React.UIEvent, messageInput?: string) => void;
  handleInputChange?: (event: React.ChangeEvent<HTMLTextAreaElement>) => void;
  enhancePrompt?: () => void;
  importChat?: (description: string, messages: UIMessage[]) => Promise<void>;
  exportChat?: () => void;
  uploadedFiles?: File[];
  setUploadedFiles?: (files: File[]) => void;
  imageDataList?: string[];
  setImageDataList?: (dataList: string[]) => void;
  actionAlert?: ActionAlert;
  clearAlert?: () => void;
  deployAlert?: DeployAlert;
  _clearDeployAlert?: () => void;
  llmErrorAlert?: LlmErrorAlertType;
  clearLlmErrorAlert?: () => void;
  completionNotice?: string | null;
  progressAnnotations?: ProgressAnnotation[];
  chatMode?: 'discuss' | 'build';
  setChatMode?: (mode: 'discuss' | 'build') => void;
  agentMode?: boolean;
  setAgentMode?: (enabled: boolean) => void;
  append?: (message: UIMessage) => void;
  designScheme?: DesignScheme;
  setDesignScheme?: (scheme: DesignScheme) => void;
  selectedElement?: ElementInfo | null;
  setSelectedElement?: (element: ElementInfo | null) => void;
  addToolOutput?: (options: { tool: string; toolCallId: string; output: unknown }) => void;
}

export const BaseChat = React.forwardRef<HTMLDivElement, BaseChatProps>(
  (
    {
      textareaRef,
      showChat = true,
      chatStarted = false,
      isStreaming = false,
      onStreamingChange,
      model,
      setModel,
      provider,
      setProvider,
      providerList,
      input = '',
      enhancingPrompt,
      handleInputChange,

      // promptEnhanced,
      enhancePrompt,
      sendMessage,
      handleStop,
      importChat,
      exportChat,
      uploadedFiles = [],
      setUploadedFiles,
      imageDataList = [],
      setImageDataList,
      messages,
      archivedMessages,
      actionAlert,
      clearAlert,
      deployAlert,
      _clearDeployAlert,
      llmErrorAlert,
      clearLlmErrorAlert,
      completionNotice,
      progressAnnotations: incomingProgressAnnotations,
      chatMode,
      setChatMode,
      agentMode,
      setAgentMode,
      append,
      designScheme,
      setDesignScheme,
      selectedElement,
      setSelectedElement,
      addToolOutput = () => {
        throw new Error('addToolOutput not implemented');
      },
    },
    ref,
  ) => {
    const managedUi = isManagedAiUiEnabled();
    const TEXTAREA_MAX_HEIGHT = chatStarted ? 400 : 200;
    const [apiKeys, setApiKeys] = useState<Record<string, string>>(() => (managedUi ? {} : getApiKeysFromCookies()));
    const [modelList, setModelList] = useState<ModelInfo[]>([]);
    const [isModelSettingsCollapsed, setIsModelSettingsCollapsed] = useState(managedUi);
    const [isListening, setIsListening] = useState(false);
    const [recognition, setRecognition] = useState<SpeechRecognition | null>(null);
    const [transcript, setTranscript] = useState('');
    const [isModelLoading, setIsModelLoading] = useState<string | undefined>('all');

    const expoUrl = useStore(expoUrlAtom);
    const showWorkbench = useStore(workbenchStore.showWorkbench);
    const [qrModalOpen, setQrModalOpen] = useState(false);
    const [sidebarCollapsed, setSidebarCollapsed] = useState(() => readStoredSidebarCollapsed(chatStarted));
    const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
    const [activeSection, setActiveSection] = useState<OrixNavSection>('assistant');
    const [chatWidth, setChatWidth] = useState<number>(DEFAULT_CHAT_PANEL_WIDTH);
    const [mobilePane, setMobilePane] = useState<'chat' | 'preview' | 'code'>('chat');
    const [processSnapshot, setProcessSnapshot] = useState<ProjectProcessSnapshot>(() => getProjectProcessSnapshot());

    useEffect(() => {
      setChatWidth(readStoredChatPanelWidth());
    }, []);

    useEffect(() => {
      setSidebarCollapsed(readStoredSidebarCollapsed(chatStarted));
    }, [chatStarted]);

    useEffect(() => {
      if (!chatStarted) {
        return undefined;
      }

      setProcessSnapshot(getProjectProcessSnapshot());

      const intervalId = window.setInterval(() => {
        setProcessSnapshot(getProjectProcessSnapshot());
      }, 1000);

      return () => {
        window.clearInterval(intervalId);
      };
    }, [chatStarted, isStreaming]);

    const handleToggleSidebarCollapse = useCallback(() => {
      setSidebarCollapsed((prev) => {
        const next = !prev;

        if (chatStarted) {
          writeStoredSidebarCollapsed(next);
        }

        return next;
      });
    }, [chatStarted]);

    const handleDividerPointerDown = useCallback(
      (event: React.PointerEvent<HTMLDivElement>) => {
        event.preventDefault();

        const startX = event.clientX;
        const startWidth = chatWidth;

        let latestWidth = startWidth;

        document.body.style.userSelect = 'none';
        document.body.style.cursor = 'col-resize';

        const handlePointerMove = (moveEvent: PointerEvent) => {
          latestWidth = clampChatPanelWidth(startWidth + (moveEvent.clientX - startX));
          setChatWidth(latestWidth);
        };

        const handlePointerUp = () => {
          window.removeEventListener('pointermove', handlePointerMove);
          window.removeEventListener('pointerup', handlePointerUp);
          window.removeEventListener('pointercancel', handlePointerUp);
          document.body.style.userSelect = '';
          document.body.style.cursor = '';
          writeStoredChatPanelWidth(latestWidth);
        };

        window.addEventListener('pointermove', handlePointerMove);
        window.addEventListener('pointerup', handlePointerUp);
        window.addEventListener('pointercancel', handlePointerUp);
      },
      [chatWidth],
    );

    const handleDividerKeyDown = useCallback(
      (event: React.KeyboardEvent<HTMLDivElement>) => {
        let nextWidth: number | undefined;

        if (event.key === 'ArrowLeft') {
          nextWidth = clampChatPanelWidth(chatWidth - CHAT_WIDTH_STEP_PX);
        } else if (event.key === 'ArrowRight') {
          nextWidth = clampChatPanelWidth(chatWidth + CHAT_WIDTH_STEP_PX);
        } else if (event.key === 'Home') {
          nextWidth = MIN_CHAT_PANEL_WIDTH;
        } else if (event.key === 'End') {
          nextWidth = MAX_CHAT_PANEL_WIDTH;
        }

        if (nextWidth !== undefined) {
          event.preventDefault();
          setChatWidth(nextWidth);
          writeStoredChatPanelWidth(nextWidth);
        }
      },
      [chatWidth],
    );

    const handleDividerDoubleClick = useCallback(() => {
      setChatWidth(DEFAULT_CHAT_PANEL_WIDTH);
      writeStoredChatPanelWidth(DEFAULT_CHAT_PANEL_WIDTH);
    }, []);

    useEffect(() => {
      if (expoUrl) {
        setQrModalOpen(true);
      }
    }, [expoUrl]);

    useEffect(() => {
      console.log(transcript);
    }, [transcript]);

    useEffect(() => {
      onStreamingChange?.(isStreaming);
    }, [isStreaming, onStreamingChange]);

    useEffect(() => {
      if (typeof window !== 'undefined' && ('SpeechRecognition' in window || 'webkitSpeechRecognition' in window)) {
        const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
        const recognition = new SpeechRecognition();
        recognition.continuous = true;
        recognition.interimResults = true;

        recognition.onresult = (event) => {
          const transcript = Array.from(event.results)
            .map((result) => result[0])
            .map((result) => result.transcript)
            .join('');

          setTranscript(transcript);

          if (handleInputChange) {
            const syntheticEvent = {
              target: { value: transcript },
            } as React.ChangeEvent<HTMLTextAreaElement>;
            handleInputChange(syntheticEvent);
          }
        };

        recognition.onerror = (event) => {
          console.error('Speech recognition error:', event.error);
          setIsListening(false);
        };

        setRecognition(recognition);
      }
    }, []);

    useEffect(() => {
      if (typeof window !== 'undefined') {
        if (managedUi) {
          setApiKeys({});
          setModelList([]);
          setIsModelLoading(undefined);

          return;
        }

        let parsedApiKeys: Record<string, string> | undefined = {};

        try {
          parsedApiKeys = getApiKeysFromCookies();
          setApiKeys(parsedApiKeys);
        } catch (error) {
          console.error('Error loading API keys from cookies:', error);
          removeSecureCookie('apiKeys');
        }

        setIsModelLoading('all');

        if (!providerList?.length) {
          setModelList([]);
          setIsModelLoading(undefined);

          return;
        }

        const activeProviderNames = providerList.map((activeProvider) => activeProvider.name).join(',');

        fetch(`/api/models?providers=${encodeURIComponent(activeProviderNames)}`)
          .then((response) => response.json())
          .then((data) => {
            const typedData = data as { modelList: ModelInfo[] };
            setModelList(typedData.modelList);
          })
          .catch((error) => {
            console.error('Error fetching model list:', error);
          })
          .finally(() => {
            setIsModelLoading(undefined);
          });
      }
    }, [providerList]);

    const onApiKeysChange = async (providerName: string, apiKey: string) => {
      if (managedUi) {
        return;
      }

      const newApiKeys = { ...apiKeys, [providerName]: apiKey };
      setApiKeys(newApiKeys);
      setSecureCookie('apiKeys', JSON.stringify(newApiKeys));

      setIsModelLoading(providerName);

      let providerModels: ModelInfo[] = [];

      try {
        const response = await fetch(`/api/models/${encodeURIComponent(providerName)}`);
        const data = await response.json();
        providerModels = (data as { modelList: ModelInfo[] }).modelList;
      } catch (error) {
        console.error('Error loading dynamic models for:', providerName, error);
      }

      // Only update models for the specific provider
      setModelList((prevModels) => {
        const otherModels = prevModels.filter((model) => model.provider !== providerName);
        return [...otherModels, ...providerModels];
      });
      setIsModelLoading(undefined);
    };

    useEffect(() => {
      if (managedUi) {
        return undefined;
      }

      const handleApiKeysUpdated = (event: Event) => {
        const { apiKeys, providerName } = (event as CustomEvent<ApiKeysUpdatedDetail>).detail;
        setApiKeys(apiKeys);
        setIsModelLoading(providerName);

        fetch(`/api/models/${encodeURIComponent(providerName)}`)
          .then((response) => response.json())
          .then((data) => {
            const providerModels = (data as { modelList: ModelInfo[] }).modelList;
            setModelList((currentModels) => [
              ...currentModels.filter((model) => model.provider !== providerName),
              ...providerModels,
            ]);
          })
          .catch((error) => {
            console.error('Error loading dynamic models for:', providerName, error);
          })
          .finally(() => setIsModelLoading(undefined));
      };

      window.addEventListener(API_KEYS_UPDATED_EVENT, handleApiKeysUpdated);

      return () => window.removeEventListener(API_KEYS_UPDATED_EVENT, handleApiKeysUpdated);
    }, []);

    const startListening = () => {
      if (recognition) {
        recognition.start();
        setIsListening(true);
      }
    };

    const stopListening = () => {
      if (recognition) {
        recognition.stop();
        setIsListening(false);
      }
    };

    const handleSendMessage = (event: React.UIEvent, messageInput?: string) => {
      if (sendMessage) {
        sendMessage(event, messageInput);
        setSelectedElement?.(null);

        if (recognition) {
          recognition.abort(); // Stop current recognition
          setTranscript(''); // Clear transcript
          setIsListening(false);

          // Clear the input by triggering handleInputChange with empty value
          if (handleInputChange) {
            const syntheticEvent = {
              target: { value: '' },
            } as React.ChangeEvent<HTMLTextAreaElement>;
            handleInputChange(syntheticEvent);
          }
        }
      }
    };

    const handleFileUpload = () => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';

      input.onchange = async (e) => {
        const file = (e.target as HTMLInputElement).files?.[0];

        if (file) {
          const reader = new FileReader();

          reader.onload = (e) => {
            const base64Image = e.target?.result as string;
            setUploadedFiles?.([...uploadedFiles, file]);
            setImageDataList?.([...imageDataList, base64Image]);
          };
          reader.readAsDataURL(file);
        }
      };

      input.click();
    };

    const handlePaste = async (e: React.ClipboardEvent) => {
      const items = e.clipboardData?.items;

      if (!items) {
        return;
      }

      for (const item of items) {
        if (item.type.startsWith('image/')) {
          e.preventDefault();

          const file = item.getAsFile();

          if (file) {
            const reader = new FileReader();

            reader.onload = (e) => {
              const base64Image = e.target?.result as string;
              setUploadedFiles?.([...uploadedFiles, file]);
              setImageDataList?.([...imageDataList, base64Image]);
            };
            reader.readAsDataURL(file);
          }

          break;
        }
      }
    };

    const baseChat = (
      <div
        ref={ref}
        className="relative flex h-full w-full overflow-hidden bg-[var(--orix-bg)]"
        data-chat-visible={showChat}
        style={
          {
            '--orix-sidebar-width': sidebarCollapsed ? `${SIDEBAR_RAIL_WIDTH_PX}px` : `${SIDEBAR_EXPANDED_WIDTH_PX}px`,
            '--orix-chat-width': `${chatWidth}px`,
          } as React.CSSProperties
        }
      >
        {/* Persistent ORIX Left Sidebar */}
        <ClientOnly>
          {() => (
            <OrixSidebar
              activeSection={activeSection}
              onSectionChange={setActiveSection}
              collapsed={sidebarCollapsed}
              onToggleCollapse={handleToggleSidebarCollapse}
              isMobileOpen={isMobileSidebarOpen}
              onCloseMobile={() => setIsMobileSidebarOpen(false)}
            />
          )}
        </ClientOnly>

        {/* Main Workspace Column */}
        <div className="flex flex-col flex-1 h-full min-w-0 overflow-hidden">
          {/* Main Workspace Header / Project Bar */}
          <OrixHeader
            onToggleMobileSidebar={() => setIsMobileSidebarOpen((prev) => !prev)}
            onExportChat={exportChat}
            activeSectionTitle={
              activeSection === 'assistant'
                ? 'ORIX Studio'
                : activeSection === 'explorer'
                  ? 'Explorer'
                  : activeSection === 'search'
                    ? 'Search'
                    : activeSection === 'git'
                      ? 'Git'
                      : 'Extensions'
            }
          />

          {/* Central Workspace Canvas / Split Panes */}
          <main className="flex-1 min-h-0 overflow-hidden relative flex flex-col">
            {!chatStarted ? (
              <OrixEmptyState
                input={input}
                onInputChange={(e) => handleInputChange?.(e)}
                onSendMessage={(e, messageInput) => handleSendMessage(e, messageInput)}
                isStreaming={isStreaming}
                onStop={handleStop}
                textareaRef={textareaRef}
                uploadedFiles={uploadedFiles}
                setUploadedFiles={setUploadedFiles}
                imageDataList={imageDataList}
                setImageDataList={setImageDataList}
                handleFileUpload={handleFileUpload}
                enhancingPrompt={enhancingPrompt}
                enhancePrompt={enhancePrompt}
                isListening={isListening}
                startListening={startListening}
                stopListening={stopListening}
                agentMode={agentMode}
                setAgentMode={setAgentMode}
                chatMode={chatMode}
                setChatMode={setChatMode}
                importChat={importChat}
                onSelectSuggestion={(promptText) => {
                  if (handleInputChange) {
                    const syntheticEvent = {
                      target: { value: promptText },
                    } as React.ChangeEvent<HTMLTextAreaElement>;
                    handleInputChange(syntheticEvent);
                  }
                }}
              />
            ) : (
              <>
                <div className="flex flex-1 min-h-0 flex-col md:flex-row w-full relative overflow-hidden">
                  {chatStarted && showChat && !showWorkbench && (
                    <WorkbenchReopenButton onClick={() => workbenchStore.showWorkbench.set(true)} />
                  )}

                  {/* Chat Pane */}
                  <div
                    className={classNames(
                      styles.Chat,
                      'flex-col min-w-0 min-h-0 h-full overflow-hidden',
                      mobilePane === 'chat' ? 'flex flex-1 md:flex-none' : 'hidden md:flex',
                      showWorkbench
                        ? 'md:w-[var(--orix-chat-width)] md:min-w-[320px] md:max-w-[560px] md:shrink-0'
                        : 'md:flex-1 md:w-full',
                    )}
                  >
                    <StickToBottom
                      className="pt-3 px-2 sm:px-5 relative flex-1 min-h-0 flex flex-col modern-scrollbar"
                      resize="smooth"
                      initial="smooth"
                    >
                      <StickToBottom.Content className="flex flex-col gap-4 relative pb-4">
                        <ClientOnly>
                          {() => (
                            <Messages
                              className="flex flex-col w-full flex-1 max-w-chat pb-4 mx-auto z-1"
                              messages={messages}
                              archivedMessages={archivedMessages}
                              isStreaming={isStreaming}
                              append={append}
                              chatMode={chatMode}
                              setChatMode={setChatMode}
                              provider={provider}
                              model={model}
                              addToolResult={addToolOutput}
                            />
                          )}
                        </ClientOnly>
                        <ScrollToBottom />
                      </StickToBottom.Content>
                      <div className="mt-auto shrink-0 flex flex-col gap-2 w-full max-w-chat mx-auto z-prompt pb-2 sm:pb-4 sticky bottom-0 bg-[var(--orix-bg)] pt-1">
                        <div className="flex flex-col gap-2">
                          {deployAlert && (
                            <DeployChatAlert
                              alert={deployAlert}
                              clearAlert={() => _clearDeployAlert?.()}
                              postMessage={(message: string | undefined) => {
                                sendMessage?.({} as any, message);
                              }}
                            />
                          )}
                          {actionAlert && (
                            <ChatAlert
                              alert={actionAlert}
                              clearAlert={() => clearAlert?.()}
                              postMessage={(message) => {
                                sendMessage?.({} as any, message);
                                clearAlert?.();
                              }}
                            />
                          )}
                          {llmErrorAlert && (
                            <LlmErrorAlert alert={llmErrorAlert} clearAlert={() => clearLlmErrorAlert?.()} />
                          )}
                          {completionNotice && (
                            <div
                              data-testid="completion-notice"
                              role="status"
                              className="rounded-[var(--orix-radius-control)] border border-[var(--orix-warning)]/40 bg-[var(--orix-warning-soft)] px-3.5 py-2.5 text-sm text-[var(--orix-text)] whitespace-pre-line"
                            >
                              {completionNotice}
                            </div>
                          )}
                        </div>
                        {chatMode === 'build' && <ToolApprovalTray messages={messages} addToolOutput={addToolOutput} />}
                        {incomingProgressAnnotations && <ProgressCompilation data={incomingProgressAnnotations} />}
                        <ChatBox
                          isModelSettingsCollapsed={isModelSettingsCollapsed}
                          setIsModelSettingsCollapsed={setIsModelSettingsCollapsed}
                          provider={provider}
                          setProvider={setProvider}
                          providerList={providerList || (PROVIDER_LIST as ProviderInfo[])}
                          model={model}
                          setModel={setModel}
                          modelList={modelList}
                          apiKeys={apiKeys}
                          isModelLoading={isModelLoading}
                          onApiKeysChange={onApiKeysChange}
                          uploadedFiles={uploadedFiles}
                          setUploadedFiles={setUploadedFiles}
                          imageDataList={imageDataList}
                          setImageDataList={setImageDataList}
                          textareaRef={textareaRef}
                          input={input}
                          handleInputChange={handleInputChange}
                          handlePaste={handlePaste}
                          TEXTAREA_MIN_HEIGHT={TEXTAREA_MIN_HEIGHT}
                          TEXTAREA_MAX_HEIGHT={TEXTAREA_MAX_HEIGHT}
                          isStreaming={isStreaming}
                          handleStop={handleStop}
                          handleSendMessage={handleSendMessage}
                          enhancingPrompt={enhancingPrompt}
                          enhancePrompt={enhancePrompt}
                          isListening={isListening}
                          startListening={startListening}
                          stopListening={stopListening}
                          chatStarted={chatStarted}
                          exportChat={exportChat}
                          qrModalOpen={qrModalOpen}
                          setQrModalOpen={setQrModalOpen}
                          handleFileUpload={handleFileUpload}
                          chatMode={chatMode}
                          setChatMode={setChatMode}
                          agentMode={agentMode}
                          setAgentMode={setAgentMode}
                          designScheme={designScheme}
                          setDesignScheme={setDesignScheme}
                          selectedElement={selectedElement}
                          setSelectedElement={setSelectedElement}
                        />
                      </div>
                    </StickToBottom>
                  </div>

                  {/* Desktop Resizable Split Divider */}
                  {showWorkbench && (
                    <div
                      role="separator"
                      tabIndex={0}
                      aria-orientation="vertical"
                      aria-label="Resize chat and workbench panes"
                      aria-valuenow={chatWidth}
                      aria-valuemin={MIN_CHAT_PANEL_WIDTH}
                      aria-valuemax={MAX_CHAT_PANEL_WIDTH}
                      onPointerDown={handleDividerPointerDown}
                      onKeyDown={handleDividerKeyDown}
                      onDoubleClick={handleDividerDoubleClick}
                      title="Drag to resize or double-click to reset"
                      className="hidden md:flex w-1.5 shrink-0 cursor-col-resize items-center justify-center bg-[var(--orix-bg)] hover:bg-[var(--orix-accent-soft)] transition-colors focus-visible:outline-none focus-visible:shadow-[var(--orix-focus-ring)] group"
                    >
                      <span
                        aria-hidden="true"
                        className="h-full w-px bg-[var(--orix-border)] group-hover:bg-[var(--orix-accent)] transition-colors"
                      />
                    </div>
                  )}

                  {/* Permanent Right Workbench Pane (Desktop) / Selected Mobile Pane */}
                  <div
                    className={classNames(
                      'flex-1 min-w-0 min-h-0 h-full overflow-hidden',
                      mobilePane === 'chat'
                        ? showWorkbench
                          ? 'hidden md:flex md:flex-col'
                          : 'hidden'
                        : 'flex flex-col',
                    )}
                  >
                    <ClientOnly>
                      {() => (
                        <Suspense fallback={null}>
                          <LazyWorkbench
                            chatStarted={chatStarted}
                            isStreaming={isStreaming}
                            selectedElement={selectedElement}
                            setSelectedElement={setSelectedElement}
                            exportChat={exportChat}
                          />
                        </Suspense>
                      )}
                    </ClientOnly>
                  </div>
                </div>

                {/* Desktop Status Bar (hidden < 768px) */}
                <WorkspaceStatusBar
                  processSnapshot={processSnapshot}
                  progressAnnotations={incomingProgressAnnotations}
                />

                {/* Mobile Single-Pane Switch (< 768px) */}
                <nav
                  aria-label="Mobile workspace switch"
                  className="md:hidden shrink-0 border-t border-[var(--orix-border)] bg-[var(--orix-panel)] px-2 py-1.5"
                >
                  <div
                    role="tablist"
                    aria-label="Mobile workspace view"
                    className="grid grid-cols-3 gap-1 rounded-[var(--orix-radius-control)] bg-[var(--orix-bg)] p-0.5 border border-[var(--orix-border)]"
                  >
                    {(
                      [
                        { id: 'chat', label: 'Chat' },
                        { id: 'preview', label: 'Preview' },
                        { id: 'code', label: 'Code' },
                      ] as const
                    ).map((item) => {
                      const active = mobilePane === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => {
                            setMobilePane(item.id);

                            if (item.id === 'preview' || item.id === 'code') {
                              workbenchStore.showWorkbench?.set(true);

                              if (typeof workbenchStore.selectWorkbenchView === 'function') {
                                workbenchStore.selectWorkbenchView(item.id, { userInitiated: true });
                              } else {
                                workbenchStore.currentView?.set(item.id);
                              }
                            }
                          }}
                          className={classNames(
                            'rounded-[var(--orix-radius-control)] py-1.5 text-xs font-medium transition-colors bg-transparent border-0 focus-visible:outline-none focus-visible:shadow-[var(--orix-focus-ring)]',
                            active
                              ? 'bg-[var(--orix-raised)] text-[var(--orix-text)] font-semibold'
                              : 'text-[var(--orix-text-muted)]',
                          )}
                        >
                          {item.label}
                        </button>
                      );
                    })}
                  </div>
                </nav>
              </>
            )}
          </main>
        </div>
        <UpgradeModal />
      </div>
    );

    return <Tooltip.Provider delayDuration={200}>{baseChat}</Tooltip.Provider>;
  },
);

function ScrollToBottom() {
  const { isAtBottom, scrollToBottom } = useStickToBottomContext();

  return (
    !isAtBottom && (
      <>
        <div className="sticky bottom-0 left-0 right-0 bg-gradient-to-t from-bolt-elements-background-depth-1 to-transparent h-20 z-10" />
        <button
          className="sticky z-50 bottom-0 left-0 right-0 text-4xl rounded-lg px-1.5 py-0.5 flex items-center justify-center mx-auto gap-2 bg-bolt-elements-background-depth-2 border border-bolt-elements-borderColor text-bolt-elements-textPrimary text-sm"
          onClick={() => scrollToBottom()}
        >
          Go to last message
          <span className="i-ph:arrow-down animate-bounce" />
        </button>
      </>
    )
  );
}
