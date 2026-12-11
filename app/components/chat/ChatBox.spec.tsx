import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatBox } from '~/components/chat/ChatBox';
import { creditsStore } from '~/lib/stores/credits';

vi.mock('remix-utils/client-only', () => ({
  ClientOnly: ({ children }: { children: () => React.ReactNode }) => <>{children()}</>,
}));

vi.mock('~/components/workbench/ExpoQrModal', () => ({
  ExpoQrModal: () => null,
}));

vi.mock('~/components/chat/SupabaseConnection', () => ({
  SupabaseConnection: () => null,
}));

function setCreditsBalance(balance: number | null) {
  creditsStore.set({
    configured: balance !== null,
    loaded: balance !== null,
    loading: false,
    error: null,
    planTier: 'free',
    account:
      balance === null
        ? null
        : {
            id: 'acc_chatbox_1',
            userId: 'usr_chatbox_1',
            balance,
            reservedBalance: 0,
            lifetimeGranted: 100,
            lifetimeSpent: 100 - balance,
            lastRefillAt: null,
            updatedAt: '2026-12-01T00:00:00.000Z',
          },
    transactions: [],
    usageLogs: [],
    upgradeModalOpen: false,
    upgradeModalReason: null,
  });
}

function renderChatBox(overrides: Partial<React.ComponentProps<typeof ChatBox>> = {}) {
  const handleSendMessage = vi.fn();

  const utils = render(
    <ChatBox
      isModelSettingsCollapsed={true}
      setIsModelSettingsCollapsed={vi.fn()}
      provider={{ name: 'ORIX AI', staticModels: [] }}
      providerList={[]}
      modelList={[]}
      apiKeys={{}}
      isModelLoading={undefined}
      onApiKeysChange={vi.fn()}
      uploadedFiles={[]}
      imageDataList={[]}
      textareaRef={React.createRef()}
      input="Build a portfolio website"
      handlePaste={vi.fn()}
      TEXTAREA_MIN_HEIGHT={76}
      TEXTAREA_MAX_HEIGHT={200}
      isStreaming={false}
      handleSendMessage={handleSendMessage}
      isListening={false}
      startListening={vi.fn()}
      stopListening={vi.fn()}
      chatStarted={true}
      chatMode="build"
      qrModalOpen={false}
      setQrModalOpen={vi.fn()}
      handleFileUpload={vi.fn()}
      {...overrides}
    />,
  );

  const sendButton = utils.container
    .querySelector('.i-ph\\:arrow-up-right')
    ?.closest('button') as HTMLButtonElement | null;

  const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;

  return { ...utils, handleSendMessage, sendButton, textarea };
}

describe('ChatBox SendButton and Enter-key submission guard', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    setCreditsBalance(null);
  });

  it('1. Managed mode + empty providerList: clicking Send calls handleSendMessage', () => {
    vi.stubEnv('VITE_ORIX_AI_MODE', 'managed');
    setCreditsBalance(100);

    const { handleSendMessage, sendButton } = renderChatBox({ providerList: [] });

    expect(sendButton).not.toBeNull();
    expect(sendButton!.disabled).toBe(false);

    fireEvent.click(sendButton!);
    expect(handleSendMessage).toHaveBeenCalledTimes(1);
  });

  it('2. Managed mode + empty providerList: pressing Enter calls handleSendMessage', () => {
    vi.stubEnv('VITE_ORIX_AI_MODE', 'managed');
    setCreditsBalance(100);

    const { handleSendMessage, textarea } = renderChatBox({ providerList: [] });

    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });
    expect(handleSendMessage).toHaveBeenCalledTimes(1);
  });

  it('3. BYOK mode + empty providerList: Send button is disabled AND Enter does not submit', () => {
    vi.stubEnv('VITE_ORIX_AI_MODE', 'byok');
    setCreditsBalance(100);

    const { handleSendMessage, sendButton, textarea } = renderChatBox({ providerList: [] });

    expect(sendButton).not.toBeNull();
    expect(sendButton!.disabled).toBe(true);

    fireEvent.click(sendButton!);
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });
    expect(handleSendMessage).not.toHaveBeenCalled();
  });

  it('4. Credits locked: neither Send nor Enter submits in both Managed and BYOK modes', () => {
    setCreditsBalance(0);

    vi.stubEnv('VITE_ORIX_AI_MODE', 'managed');

    const managed = renderChatBox({ providerList: [] });
    expect(managed.sendButton).not.toBeNull();
    expect(managed.sendButton!.disabled).toBe(true);
    fireEvent.click(managed.sendButton!);
    fireEvent.keyDown(managed.textarea, { key: 'Enter', shiftKey: false });
    expect(managed.handleSendMessage).not.toHaveBeenCalled();
    managed.unmount();

    vi.stubEnv('VITE_ORIX_AI_MODE', 'byok');

    const byok = renderChatBox({ providerList: [{ name: 'Deepseek', staticModels: [] }] });
    expect(byok.sendButton).not.toBeNull();
    expect(byok.sendButton!.disabled).toBe(true);
    fireEvent.click(byok.sendButton!);
    fireEvent.keyDown(byok.textarea, { key: 'Enter', shiftKey: false });
    expect(byok.handleSendMessage).not.toHaveBeenCalled();
  });

  it('5. Streaming + credits locked: Stop button stays enabled, calls handleStop, and does NOT open upgrade modal', () => {
    setCreditsBalance(0);
    vi.stubEnv('VITE_ORIX_AI_MODE', 'managed');

    const handleStop = vi.fn();

    const { container, handleSendMessage } = renderChatBox({
      providerList: [],
      isStreaming: true,
      handleStop,
    });

    const stopButton = container
      .querySelector('.i-ph\\:stop-circle-bold')
      ?.closest('button') as HTMLButtonElement | null;
    expect(stopButton).not.toBeNull();
    expect(stopButton!.disabled).toBe(false);

    fireEvent.click(stopButton!);
    expect(handleStop).toHaveBeenCalledTimes(1);
    expect(handleSendMessage).not.toHaveBeenCalled();
    expect(creditsStore.get().upgradeModalOpen).toBe(false);
  });

  it('6. Discuss mode notice: shown in Discuss, hidden in Agent, and Switch to Agent calls mode setters', () => {
    vi.stubEnv('VITE_ORIX_AI_MODE', 'managed');
    setCreditsBalance(100);

    const setAgentMode = vi.fn();
    const setChatMode = vi.fn();

    const agentView = renderChatBox({ chatMode: 'build', agentMode: true, setAgentMode, setChatMode });
    expect(
      screen.queryByText("Discuss mode answers questions but doesn't write code. Switch to Agent to build."),
    ).toBeNull();
    agentView.unmount();

    renderChatBox({ chatMode: 'discuss', agentMode: false, setAgentMode, setChatMode });
    expect(
      screen.getByText("Discuss mode answers questions but doesn't write code. Switch to Agent to build."),
    ).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Switch to Agent' }));
    expect(setAgentMode).toHaveBeenCalledWith(true);
    expect(setChatMode).toHaveBeenCalledWith('build');
  });
});
