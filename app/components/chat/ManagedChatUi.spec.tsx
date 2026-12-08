import { render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_TAB_CONFIG } from '~/components/@settings/core/constants';
import { ChatBox } from '~/components/chat/ChatBox';
import { isManagedAiUiEnabled } from '~/lib/ai/managed-mode';

vi.mock('remix-utils/client-only', () => ({
  ClientOnly: ({ children }: { children: () => React.ReactNode }) => <>{children()}</>,
}));

vi.mock('~/components/workbench/ExpoQrModal', () => ({
  ExpoQrModal: () => null,
}));

vi.mock('~/components/chat/SupabaseConnection', () => ({
  SupabaseConnection: () => null,
}));

describe('S1-08 Frontend Managed AI UI Integration', () => {
  it('19. hides DeepSeek/Qwen model selector, API key manager, and BYOK settings tabs while keeping workbench composer ready', () => {
    expect(isManagedAiUiEnabled()).toBe(true);
    expect(DEFAULT_TAB_CONFIG.some((t) => t.id === 'cloud-providers' || t.id === 'local-providers')).toBe(false);

    render(
      <ChatBox
        isModelSettingsCollapsed={false}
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
        input=""
        handlePaste={vi.fn()}
        TEXTAREA_MIN_HEIGHT={76}
        TEXTAREA_MAX_HEIGHT={200}
        isStreaming={false}
        handleSendMessage={vi.fn()}
        isListening={false}
        startListening={vi.fn()}
        stopListening={vi.fn()}
        chatStarted={false}
        chatMode="build"
        qrModalOpen={false}
        setQrModalOpen={vi.fn()}
        handleFileUpload={vi.fn()}
      />,
    );

    expect(screen.queryByText('Model Settings')).toBeNull();
    expect(screen.queryByText(/DeepSeek/i)).toBeNull();
    expect(screen.queryByText(/Qwen/i)).toBeNull();
    expect(screen.queryByPlaceholderText(/API Key/i)).toBeNull();
    expect(screen.getByPlaceholderText('What would you like to build with ORIX?')).toBeDefined();
  });
});
