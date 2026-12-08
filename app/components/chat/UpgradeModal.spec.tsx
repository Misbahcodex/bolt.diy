import { act, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatBox } from '~/components/chat/ChatBox';
import { OrixEmptyState } from '~/components/chat/OrixEmptyState';
import { UpgradeModal } from '~/components/chat/UpgradeModal';
import { closeUpgradeModal, creditsStore, openUpgradeModal } from '~/lib/stores/credits';

vi.mock('remix-utils/client-only', () => ({
  ClientOnly: ({ children }: { children: () => React.ReactNode }) => <>{children()}</>,
}));

vi.mock('~/components/workbench/ExpoQrModal', () => ({
  ExpoQrModal: () => null,
}));

vi.mock('~/components/chat/SupabaseConnection', () => ({
  SupabaseConnection: () => null,
}));

function resetCreditsStore(balance: number | null = 100) {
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
            id: 'acc_ui_1',
            userId: 'usr_ui_1',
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

describe('Zero-credit input lock & UpgradeModal UI', () => {
  afterEach(() => {
    closeUpgradeModal();
    resetCreditsStore(null);
  });

  it('locks prompt textarea and opens UpgradeModal from OrixEmptyState when credits reach 0', () => {
    resetCreditsStore(0);
    const onSendMessage = vi.fn();

    render(
      <MemoryRouter>
        <OrixEmptyState
          input="Build a CRM app"
          onInputChange={vi.fn()}
          onSendMessage={onSendMessage}
          handleFileUpload={vi.fn()}
          enhancePrompt={vi.fn()}
          importChat={vi.fn()}
        />
        <UpgradeModal />
      </MemoryRouter>,
    );

    const textarea = screen.getByPlaceholderText('0 credits remaining — upgrade to continue building.') as HTMLTextAreaElement;
    expect(textarea.disabled).toBe(true);

    const upgradeBtn = screen.getByRole('button', { name: 'Upgrade' });
    fireEvent.click(upgradeBtn);

    expect(screen.getByText('0 Credits Remaining')).toBeDefined();
    expect(screen.getByText(/Prompt input is locked until your balance is refilled/i)).toBeDefined();
    expect(screen.getByRole('link', { name: 'Account & Credits' })).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByText('0 Credits Remaining')).toBeNull();
  });

  it('locks ChatBox composer at 0 credits and renders Tier-3 locked upgrade guidance', () => {
    resetCreditsStore(0);

    render(
      <MemoryRouter>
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
          input="Add dark mode"
          handlePaste={vi.fn()}
          TEXTAREA_MIN_HEIGHT={76}
          TEXTAREA_MAX_HEIGHT={200}
          isStreaming={false}
          handleSendMessage={vi.fn()}
          isListening={false}
          startListening={vi.fn()}
          stopListening={vi.fn()}
          chatStarted={true}
          chatMode="build"
          qrModalOpen={false}
          setQrModalOpen={vi.fn()}
          handleFileUpload={vi.fn()}
        />
        <UpgradeModal />
      </MemoryRouter>,
    );

    const chatTextarea = screen.getByPlaceholderText(
      '0 credits remaining — upgrade your plan to continue building.',
    ) as HTMLTextAreaElement;
    expect(chatTextarea.disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Upgrade' })).toBeDefined();

    act(() => {
      openUpgradeModal('tier_3_locked');
    });
    expect(screen.getByText('Tier 3 Deep Reasoning Requires Pro')).toBeDefined();
    expect(screen.getByText(/locked on the Free plan/i)).toBeDefined();
  });
});
