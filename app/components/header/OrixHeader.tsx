import { useStore } from '@nanostores/react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { atom } from 'nanostores';
import React, { useState } from 'react';
import { ClientOnly } from 'remix-utils/client-only';
import { DeployButton } from '~/components/deploy/DeployButton';
import { ReportBugPanel } from '~/components/header/ReportBugPanel';
import { ThemeSwitch } from '~/components/ui/ThemeSwitch';
import { description as descriptionStore } from '~/lib/persistence';
import { ChatDescription } from '~/lib/persistence/ChatDescription.client';
import { chatStore } from '~/lib/stores/chat';
import { creditsStore, openUpgradeModal } from '~/lib/stores/credits';
import { setTheme, themeStore, type Theme } from '~/lib/stores/theme';
import { workbenchStore, type WorkbenchViewType } from '~/lib/stores/workbench';
import { classNames } from '~/utils/classNames';

interface OrixHeaderProps {
  onToggleMobileSidebar?: () => void;
  onExportChat?: () => void;
  activeSectionTitle?: string;
}

const VIEW_TABS: Array<{ id: WorkbenchViewType; label: string }> = [
  { id: 'preview', label: 'Preview' },
  { id: 'code', label: 'Code' },
  { id: 'diff', label: 'Diff' },
];

const FALLBACK_BOOL_ATOM = atom(false);
const FALLBACK_VIEW_ATOM = atom<WorkbenchViewType>('code');
const FALLBACK_DESC_ATOM = atom<string | undefined>(undefined);

export const OrixHeader: React.FC<OrixHeaderProps> = ({
  onToggleMobileSidebar,
  onExportChat,
  activeSectionTitle = 'ORIX Studio',
}) => {
  const chat = useStore(chatStore);
  const showWorkbench = useStore(workbenchStore.showWorkbench ?? FALLBACK_BOOL_ATOM);
  const currentView = useStore(workbenchStore.currentView ?? FALLBACK_VIEW_ATOM);
  const currentDescription = useStore(descriptionStore ?? FALLBACK_DESC_ATOM);
  const creditsState = useStore(creditsStore);
  const currentTheme = useStore(themeStore);
  const [isReportBugOpen, setIsReportBugOpen] = useState(false);

  const handleSelectView = (view: WorkbenchViewType) => {
    workbenchStore.showWorkbench?.set(true);

    if (typeof workbenchStore.selectWorkbenchView === 'function') {
      workbenchStore.selectWorkbenchView(view, { userInitiated: true });
    } else {
      workbenchStore.currentView?.set(view);
    }
  };

  const creditsLabel =
    creditsState.configured && creditsState.account
      ? `${creditsState.account.balance.toFixed(2)} credits`
      : creditsState.loading
        ? 'Credits...'
        : 'Credits';

  if (!chat.started) {
    return (
      <header className="h-12 shrink-0 flex items-center justify-between px-3 md:px-4 border-b border-[var(--orix-border)] bg-[var(--orix-panel)] select-none z-20">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onToggleMobileSidebar}
            aria-label="Open navigation menu"
            className="md:hidden p-1.5 rounded-[var(--orix-radius-control)] bg-transparent text-[var(--orix-text-muted)] hover:text-[var(--orix-text)] hover:bg-[var(--orix-raised)] transition-colors focus-visible:outline-none focus-visible:shadow-[var(--orix-focus-ring)]"
            title="Open menu"
          >
            <div className="i-ph:list text-lg" />
          </button>

          <div className="flex items-center gap-2 text-xs min-w-0">
            <div className="w-5 h-5 rounded-[var(--orix-radius-control)] bg-[var(--orix-accent-soft)] flex items-center justify-center text-[var(--orix-accent)] shrink-0">
              <div className="i-ph:sparkle-fill text-xs" />
            </div>
            <span className="font-semibold text-xs text-[var(--orix-text)] truncate">{activeSectionTitle}</span>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => openUpgradeModal('upgrade_prompt')}
            aria-label={`View credits (${creditsLabel})`}
            className="hidden sm:inline-flex items-center gap-1.5 rounded-[var(--orix-radius-control)] border border-[var(--orix-border)] bg-[var(--orix-raised)] px-2.5 py-1 text-xs font-medium text-[var(--orix-text)] hover:border-[var(--orix-accent)] transition-colors focus-visible:outline-none focus-visible:shadow-[var(--orix-focus-ring)]"
          >
            <div className="i-ph:coins text-sm text-[var(--orix-accent)]" />
            <span>{creditsLabel}</span>
          </button>

          <ClientOnly>{() => <ThemeSwitch />}</ClientOnly>

          <button
            type="button"
            onClick={() => setIsReportBugOpen(true)}
            aria-label="Report a bug"
            className="p-1.5 rounded-[var(--orix-radius-control)] border border-[var(--orix-border)] bg-transparent text-[var(--orix-text-muted)] hover:text-[var(--orix-text)] hover:bg-[var(--orix-raised)] transition-colors focus-visible:outline-none focus-visible:shadow-[var(--orix-focus-ring)]"
            title="Report a bug"
          >
            <div className="i-ph:bug text-base" />
          </button>

          <ReportBugPanel open={isReportBugOpen} onClose={() => setIsReportBugOpen(false)} />
        </div>
      </header>
    );
  }

  return (
    <header className="h-12 shrink-0 flex items-center justify-between gap-2 px-3 md:px-4 border-b border-[var(--orix-border)] bg-[var(--orix-panel)] select-none z-20">
      {/* Left: Mobile menu trigger + inline editable project name */}
      <div className="flex items-center gap-2 min-w-0 flex-1 md:flex-initial md:max-w-[280px]">
        <button
          type="button"
          onClick={onToggleMobileSidebar}
          aria-label="Open navigation menu"
          className="md:hidden p-1.5 rounded-[var(--orix-radius-control)] bg-transparent text-[var(--orix-text-muted)] hover:text-[var(--orix-text)] hover:bg-[var(--orix-raised)] transition-colors focus-visible:outline-none focus-visible:shadow-[var(--orix-focus-ring)] shrink-0"
          title="Open menu"
        >
          <div className="i-ph:list text-lg" />
        </button>

        <div className="min-w-0 truncate text-sm font-medium text-[var(--orix-text)]">
          <ClientOnly>
            {() => (currentDescription ? <ChatDescription /> : <span className="truncate">Untitled project</span>)}
          </ClientOnly>
        </div>
      </div>

      {/* Center: Segmented view control (Desktop / Tablet) */}
      <div
        role="tablist"
        aria-label="Workspace view"
        className="hidden md:flex items-center p-0.5 rounded-[var(--orix-radius-control)] bg-[var(--orix-bg)] border border-[var(--orix-border)] text-xs"
      >
        {VIEW_TABS.map((tab) => {
          const isActive = showWorkbench && currentView === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => handleSelectView(tab.id)}
              className={classNames(
                'px-3 py-1 rounded-[var(--orix-radius-control)] font-medium transition-colors text-xs bg-transparent border-0 focus-visible:outline-none focus-visible:shadow-[var(--orix-focus-ring)]',
                isActive
                  ? 'bg-[var(--orix-raised)] text-[var(--orix-text)] font-semibold shadow-[var(--orix-shadow-sm)]'
                  : 'text-[var(--orix-text-muted)] hover:text-[var(--orix-text)]',
              )}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Right: Credits pill, Publish CTA, Overflow menu */}
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => openUpgradeModal('upgrade_prompt')}
          aria-label={`Credits balance: ${creditsLabel}`}
          className="hidden md:inline-flex items-center gap-1.5 rounded-[var(--orix-radius-control)] border border-[var(--orix-border)] bg-[var(--orix-raised)] px-2.5 py-1 text-xs font-medium text-[var(--orix-text)] hover:border-[var(--orix-accent)] transition-colors focus-visible:outline-none focus-visible:shadow-[var(--orix-focus-ring)]"
        >
          <div className="i-ph:coins text-sm text-[var(--orix-accent)]" />
          <span>{creditsLabel}</span>
        </button>

        <ClientOnly>
          {() => (
            <div className="hidden md:flex">
              <DeployButton label="Publish" />
            </div>
          )}
        </ClientOnly>

        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button
              type="button"
              aria-label="More actions"
              title="More actions"
              className="p-1.5 rounded-[var(--orix-radius-control)] border border-[var(--orix-border)] bg-[var(--orix-raised)] text-[var(--orix-text-muted)] hover:text-[var(--orix-text)] hover:border-[var(--orix-accent)] transition-colors focus-visible:outline-none focus-visible:shadow-[var(--orix-focus-ring)]"
            >
              <div className="i-ph:dots-three-bold text-base" />
            </button>
          </DropdownMenu.Trigger>

          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="end"
              sideOffset={6}
              className="z-[250] min-w-[210px] rounded-[var(--orix-radius-panel)] border border-[var(--orix-border)] bg-[var(--orix-panel)] p-1 text-xs text-[var(--orix-text)] shadow-[var(--orix-shadow-popover)]"
            >
              <DropdownMenu.Item
                className="md:hidden flex items-center gap-2 rounded-[var(--orix-radius-control)] px-2.5 py-1.5 cursor-pointer outline-none hover:bg-[var(--orix-raised)] focus:bg-[var(--orix-raised)]"
                onSelect={() => openUpgradeModal('upgrade_prompt')}
              >
                <div className="i-ph:coins text-sm text-[var(--orix-accent)]" />
                <span>{creditsLabel}</span>
              </DropdownMenu.Item>

              <DropdownMenu.Item
                className="flex items-center gap-2 rounded-[var(--orix-radius-control)] px-2.5 py-1.5 cursor-pointer outline-none hover:bg-[var(--orix-raised)] focus:bg-[var(--orix-raised)]"
                onSelect={() => workbenchStore.showWorkbench?.set(!showWorkbench)}
              >
                <div className="i-ph:sidebar-simple text-sm text-[var(--orix-text-muted)]" />
                <span>{showWorkbench ? 'Hide panels' : 'Show panels'}</span>
              </DropdownMenu.Item>

              <DropdownMenu.Separator className="my-1 h-px bg-[var(--orix-border)]" />

              <DropdownMenu.Label className="px-2.5 py-1 text-[11px] font-medium text-[var(--orix-text-muted)]">
                Export
              </DropdownMenu.Label>
              <DropdownMenu.Item
                className="flex items-center gap-2 rounded-[var(--orix-radius-control)] px-2.5 py-1.5 cursor-pointer outline-none hover:bg-[var(--orix-raised)] focus:bg-[var(--orix-raised)]"
                onSelect={() => workbenchStore.downloadZip?.()}
              >
                <div className="i-ph:file-zip text-sm text-[var(--orix-text-muted)]" />
                <span>Download code</span>
              </DropdownMenu.Item>
              {onExportChat && (
                <DropdownMenu.Item
                  className="flex items-center gap-2 rounded-[var(--orix-radius-control)] px-2.5 py-1.5 cursor-pointer outline-none hover:bg-[var(--orix-raised)] focus:bg-[var(--orix-raised)]"
                  onSelect={onExportChat}
                >
                  <div className="i-ph:chat-text text-sm text-[var(--orix-text-muted)]" />
                  <span>Export chat</span>
                </DropdownMenu.Item>
              )}

              <DropdownMenu.Separator className="my-1 h-px bg-[var(--orix-border)]" />

              <DropdownMenu.Label className="px-2.5 py-1 text-[11px] font-medium text-[var(--orix-text-muted)]">
                Theme
              </DropdownMenu.Label>
              {(['dark', 'light', 'system'] as Theme[]).map((mode) => (
                <DropdownMenu.Item
                  key={mode}
                  className="flex items-center justify-between rounded-[var(--orix-radius-control)] px-2.5 py-1.5 cursor-pointer outline-none hover:bg-[var(--orix-raised)] focus:bg-[var(--orix-raised)]"
                  onSelect={() => setTheme(mode)}
                >
                  <span>{mode === 'dark' ? 'Dark' : mode === 'light' ? 'Light' : 'System'}</span>
                  {currentTheme === mode && <div className="i-ph:check text-xs text-[var(--orix-accent)]" />}
                </DropdownMenu.Item>
              ))}

              <DropdownMenu.Separator className="my-1 h-px bg-[var(--orix-border)]" />

              <DropdownMenu.Item
                className="flex items-center gap-2 rounded-[var(--orix-radius-control)] px-2.5 py-1.5 cursor-pointer outline-none hover:bg-[var(--orix-raised)] focus:bg-[var(--orix-raised)]"
                onSelect={() => setIsReportBugOpen(true)}
              >
                <div className="i-ph:bug text-sm text-[var(--orix-text-muted)]" />
                <span>Report a bug</span>
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>

        <ReportBugPanel open={isReportBugOpen} onClose={() => setIsReportBugOpen(false)} />
      </div>
    </header>
  );
};
