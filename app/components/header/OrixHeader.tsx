import { useStore } from '@nanostores/react';
import React, { useState } from 'react';
import { ClientOnly } from 'remix-utils/client-only';
import { DeployButton } from '~/components/deploy/DeployButton';
import { ReportBugPanel } from '~/components/header/ReportBugPanel';
import { ThemeSwitch } from '~/components/ui/ThemeSwitch';
import { ChatDescription } from '~/lib/persistence/ChatDescription.client';
import { chatStore } from '~/lib/stores/chat';
import { workbenchStore, type WorkbenchViewType } from '~/lib/stores/workbench';
import { classNames } from '~/utils/classNames';

interface OrixHeaderProps {
  onToggleMobileSidebar?: () => void;
  onExportChat?: () => void;
  activeSectionTitle?: string;
}

export const OrixHeader: React.FC<OrixHeaderProps> = ({
  onToggleMobileSidebar,
  onExportChat,
  activeSectionTitle = 'AI Assistant',
}) => {
  const chat = useStore(chatStore);
  const showWorkbench = useStore(workbenchStore.showWorkbench);
  const currentView = useStore(workbenchStore.currentView);
  const previews = useStore(workbenchStore.previews);
  const [isReportBugOpen, setIsReportBugOpen] = useState(false);

  const hasActivePreview = previews.length > 0;

  return (
    <header className="h-13 shrink-0 flex items-center justify-between px-4 border-b border-[var(--orix-border)] bg-[var(--orix-bg-surface)] select-none z-20">
      {/* Left: Mobile Sidebar Trigger & Breadcrumb / Section Title */}
      <div className="flex items-center gap-3">
        {/* Mobile Hamburger */}
        <button
          type="button"
          onClick={onToggleMobileSidebar}
          className="lg:hidden p-1.5 rounded-md text-[var(--orix-text-secondary)] hover:text-[var(--orix-text-primary)] hover:bg-[var(--orix-border-subtle)] transition-colors"
          title="Open Menu"
        >
          <div className="i-ph:list text-lg" />
        </button>

        {/* Section / Workspace Breadcrumbs */}
        <div className="flex items-center gap-2 text-xs">
          <div className="w-5 h-5 rounded-md bg-[var(--orix-pale-jade-light)] flex items-center justify-center text-[var(--orix-rich-teal)]">
            <div className="i-ph:sparkle-fill text-xs text-[var(--orix-rich-teal)]" />
          </div>

          <span className="font-semibold text-xs text-[var(--orix-text-primary)] tracking-tight">
            {activeSectionTitle}
          </span>

          {chat.started && (
            <>
              <span className="text-[var(--orix-text-tertiary)]">/</span>
              <span className="truncate max-w-[200px] sm:max-w-[320px] text-[var(--orix-text-secondary)] font-normal">
                <ClientOnly>{() => <ChatDescription />}</ClientOnly>
              </span>
            </>
          )}
        </div>
      </div>

      {/* Right: Workspace Contextual Actions & Controls */}
      <div className="flex items-center gap-1.5">
        {chat.started && (
          <>
            {/* View Switching Tabs (Code | Diff | Preview) */}
            <div className="hidden sm:flex items-center p-0.5 rounded-lg bg-[var(--orix-border-subtle)] border border-[var(--orix-border)] text-xs">
              {(['code', 'diff', 'preview'] as WorkbenchViewType[]).map((view) => {
                const isActive = showWorkbench && currentView === view;
                return (
                  <button
                    key={view}
                    type="button"
                    onClick={() => {
                      workbenchStore.showWorkbench.set(true);
                      workbenchStore.currentView.set(view);
                    }}
                    className={classNames(
                      'px-2.5 py-1 rounded-md capitalize font-medium transition-all text-xs',
                      isActive
                        ? 'bg-[var(--orix-bg-surface)] text-[var(--orix-text-primary)] shadow-xs font-semibold'
                        : 'text-[var(--orix-text-secondary)] hover:text-[var(--orix-text-primary)]',
                    )}
                  >
                    {view}
                  </button>
                );
              })}
            </div>

            {/* Toggle Workbench Drawer Button */}
            <button
              type="button"
              onClick={() => workbenchStore.showWorkbench.set(!showWorkbench)}
              className={classNames(
                'p-1.5 rounded-lg border text-xs transition-colors flex items-center gap-1.5 font-medium',
                showWorkbench
                  ? 'border-[var(--orix-rich-teal)] text-[var(--orix-text-primary)] bg-[var(--orix-pale-jade-light)]'
                  : 'border-[var(--orix-border)] text-[var(--orix-text-secondary)] hover:bg-[var(--orix-border-subtle)] hover:text-[var(--orix-text-primary)]',
              )}
              title={showWorkbench ? 'Collapse Workbench' : 'Expand Workbench'}
            >
              <div className="i-ph:sidebar-simple text-base" />
              <span className="hidden md:inline">{showWorkbench ? 'Hide Panels' : 'Show Panels'}</span>
            </button>
          </>
        )}

        {/* Live Preview Run Button */}
        {chat.started && (
          <button
            type="button"
            onClick={() => {
              workbenchStore.showWorkbench.set(true);
              workbenchStore.currentView.set('preview');
            }}
            className="p-1.5 rounded-lg border border-[var(--orix-border)] text-[var(--orix-text-secondary)] hover:text-[var(--orix-rich-teal)] hover:bg-[var(--orix-border-subtle)] transition-colors"
            title="Open Live Preview"
          >
            <div className="i-ph:play text-base" />
          </button>
        )}

        {/* Deploy Action (Only visible in active development with project) */}
        {chat.started && (
          <ClientOnly>
            {() => (
              <div>
                <DeployButton />
              </div>
            )}
          </ClientOnly>
        )}

        {/* Share / Export Action */}
        {onExportChat && (
          <button
            type="button"
            onClick={onExportChat}
            className="p-1.5 rounded-lg border border-[var(--orix-border)] text-[var(--orix-text-secondary)] hover:text-[var(--orix-text-primary)] hover:bg-[var(--orix-border-subtle)] transition-colors"
            title="Export or Share Chat"
          >
            <div className="i-ph:share-network text-base" />
          </button>
        )}

        {/* Theme Mode Switcher (Light / Dark / System) */}
        <ClientOnly>
          {() => <ThemeSwitch />}
        </ClientOnly>

        {/* Bug Report */}
        <button
          type="button"
          onClick={() => setIsReportBugOpen(true)}
          className="p-1.5 rounded-lg border border-[var(--orix-border)] text-[var(--orix-text-secondary)] hover:text-[var(--orix-text-primary)] hover:bg-[var(--orix-border-subtle)] transition-colors"
          title="Report Bug / Feedback"
        >
          <div className="i-ph:bug text-base" />
        </button>

        <ReportBugPanel open={isReportBugOpen} onClose={() => setIsReportBugOpen(false)} />
      </div>
    </header>
  );
};
