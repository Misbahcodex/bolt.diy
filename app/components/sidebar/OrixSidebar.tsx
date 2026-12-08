import { useStore } from '@nanostores/react';
import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Form, Link, useLocation } from 'react-router';
import { toast } from 'react-toastify';
import { HistoryItem } from './HistoryItem';
import { binDates } from './date-binning';
import { Dialog, DialogButton, DialogDescription, DialogRoot, DialogTitle } from '~/components/ui/Dialog';
import { DocumentationPanel } from '~/components/ui/DocumentationPanel';
import type { TabType } from '~/components/@settings/core/types';
import { useSearchFilter } from '~/lib/hooks/useSearchFilter';
import { db, deleteById, getAll, chatId, type ChatHistoryItem, useChatHistory } from '~/lib/persistence';
import { deleteCloudProject, fetchCloudProjects } from '~/lib/persistence/cloudSync';
import { creditsStore, fetchCreditsSummary } from '~/lib/stores/credits';
import { profileStore } from '~/lib/stores/profile';
import { workbenchStore } from '~/lib/stores/workbench';
import { classNames } from '~/utils/classNames';

const LazyControlPanel = lazy(() =>
  import('~/components/@settings/core/ControlPanel').then((m) => ({ default: m.ControlPanel })),
);

export type OrixNavSection = 'assistant' | 'explorer' | 'search' | 'git' | 'extensions';

interface OrixSidebarProps {
  activeSection?: OrixNavSection;
  onSectionChange?: (section: OrixNavSection) => void;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  isMobileOpen?: boolean;
  onCloseMobile?: () => void;
  onOpenGitModal?: () => void;
  onOpenMcpTools?: () => void;
}

export const OrixSidebar: React.FC<OrixSidebarProps> = ({
  activeSection = 'assistant',
  onSectionChange,
  collapsed = false,
  onToggleCollapse,
  isMobileOpen = false,
  onCloseMobile,
  onOpenGitModal,
  onOpenMcpTools,
}) => {
  const location = useLocation();
  const currentChatId = useStore(chatId);
  const profile = useStore(profileStore);
  const creditsState = useStore(creditsStore);
  const [historyList, setHistoryList] = useState<ChatHistoryItem[]>([]);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isDocumentationOpen, setIsDocumentationOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<TabType | undefined>(undefined);
  const [deleteDialogItem, setDeleteDialogItem] = useState<ChatHistoryItem | null>(null);
  const [showHistoryPane, setShowHistoryPane] = useState(false);

  const loadEntries = useCallback(() => {
    const loadLocalAndCloud = async () => {
      const localItems = db
        ? (await getAll(db).catch(() => [])).filter((item) => item.urlId && item.description)
        : [];
      const cloudRes = await fetchCloudProjects();
      const knownIds = new Set<string>();
      for (const item of localItems) {
        knownIds.add(item.id);
        if (item.urlId) knownIds.add(item.urlId);
      }

      const cloudOnlyItems: ChatHistoryItem[] = cloudRes.projects
        .filter((cp) => !knownIds.has(cp.id) && !(cp.localId && knownIds.has(cp.localId)) && !(cp.urlId && knownIds.has(cp.urlId)))
        .map((cp) => ({
          id: cp.localId || cp.id,
          urlId: cp.urlId || cp.id,
          description: cp.description || cp.title,
          messages: [],
          timestamp: cp.updatedAt,
          metadata: cp.metadata,
        }));

      setHistoryList([...localItems, ...cloudOnlyItems]);
    };

    void loadLocalAndCloud().catch((error) => console.error('Failed to load chat history:', error));
  }, []);

  useEffect(() => {
    loadEntries();
  }, [loadEntries, currentChatId]);

  useEffect(() => {
    if (!creditsState.loaded && !creditsState.loading) {
      void fetchCreditsSummary();
    }
  }, [creditsState.loaded, creditsState.loading]);

  const { filteredItems: filteredHistory, handleSearchChange } = useSearchFilter({
    items: historyList,
    searchFields: ['description'],
  });

  const handleDeleteChat = useCallback(
    async (item: ChatHistoryItem) => {
      if (!db) return;
      try {
        await deleteById(db, item.id);
        void deleteCloudProject(item.urlId || item.id);
        loadEntries();
        toast.success('Chat deleted');
        if (currentChatId === item.id) {
          window.location.href = '/studio';
        }
      } catch (err: any) {
        toast.error(`Failed to delete chat: ${err?.message}`);
      }
    },
    [currentChatId, loadEntries],
  );

  const handleNavClick = (section: OrixNavSection) => {
    onSectionChange?.(section);

    if (section === 'explorer') {
      setShowHistoryPane((prev) => !prev);
    } else if (section === 'search') {
      setShowHistoryPane(true);
    } else if (section === 'git') {
      if (onOpenGitModal) {
        onOpenGitModal();
      } else {
        setSettingsInitialTab('connectors');
        setIsSettingsOpen(true);
      }
    } else if (section === 'extensions') {
      if (onOpenMcpTools) {
        onOpenMcpTools();
      } else {
        setSettingsInitialTab('mcp');
        setIsSettingsOpen(true);
      }
    } else if (section === 'assistant') {
      setShowHistoryPane(false);
    }

    if (onCloseMobile) {
      onCloseMobile();
    }
  };

  const navItems = [
    {
      id: 'explorer' as OrixNavSection,
      label: 'Explorer',
      icon: 'i-ph:folder-simple',
      badge: historyList.length > 0 ? historyList.length : undefined,
    },
    {
      id: 'search' as OrixNavSection,
      label: 'Search',
      icon: 'i-ph:magnifying-glass',
    },
    {
      id: 'assistant' as OrixNavSection,
      label: 'AI Assistant',
      icon: 'i-ph:sparkle-fill',
    },
    {
      id: 'git' as OrixNavSection,
      label: 'Git',
      icon: 'i-ph:git-branch',
    },
    {
      id: 'extensions' as OrixNavSection,
      label: 'Extensions',
      icon: 'i-ph:puzzle-piece',
    },
  ];

  return (
    <>
      {/* Mobile Backdrop */}
      {isMobileOpen && (
        <div
          className="fixed inset-0 bg-black/40 z-40 lg:hidden backdrop-blur-xs"
          onClick={onCloseMobile}
          aria-hidden="true"
        />
      )}

      {/* Main Sidebar Shell */}
      <aside
        className={classNames(
          'h-full flex flex-col justify-between shrink-0 select-none transition-all duration-200 z-30',
          'bg-gradient-to-b from-[#112031] via-[#112031] to-[#152D35] dark:from-[#101B2B] dark:via-[#0d1624] dark:to-[#0a121c] border-r border-[#1e343d] dark:border-[#2B414B] text-[#F8FFFE]',
          collapsed ? 'w-[64px]' : 'w-[230px]',
          'fixed lg:relative inset-y-0 left-0',
          isMobileOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0',
        )}
      >
        {/* Top Brand Header */}
        <div>
          <div className="flex items-center justify-between h-14 px-4 border-b border-[#1e343d] dark:border-[#2B414B]">
            <Link
              to="/studio"
              className="flex items-center gap-2.5 overflow-hidden group focus-visible:outline-none"
              title="ORIX Studio"
            >
              {/* ORIX Geometric Prism Icon */}
              <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-[#345B63] to-[#152D35] border border-[rgba(212,236,221,0.25)] flex items-center justify-center text-[#D4ECDD] shrink-0 shadow-sm group-hover:from-[#3e6a73] group-hover:to-[#1e3c46] transition-all">
                <div className="i-ph:sparkle-fill text-sm text-[var(--orix-pale-jade)]" />
              </div>

              {!collapsed && (
                <div className="flex flex-col truncate">
                  <span className="font-bold text-sm tracking-tight text-[#F8FFFE]">
                    ORIX Studio
                  </span>
                </div>
              )}
            </Link>

            {/* Collapse / Expand Toggle Button */}
            <button
              type="button"
              onClick={onToggleCollapse}
              className={classNames(
                'p-1.5 rounded-md text-[#95b8b2] hover:text-[#F8FFFE] hover:bg-[#345B63]/25 transition-colors bg-transparent border-0',
                collapsed && 'mx-auto',
              )}
              title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            >
              <div className={classNames('text-lg', collapsed ? 'i-ph:sidebar-simple' : 'i-ph:sidebar-simple-duotone')} />
            </button>
          </div>

          {/* Navigation Section */}
          <div className="px-2.5 py-3">
            {!collapsed && (
              <div className="px-2 pb-1.5 text-[10px] font-bold tracking-wider uppercase text-[#6c8c92]">
                Menu
              </div>
            )}

            <nav className="flex flex-col gap-0.5">
              {navItems.map((item) => {
                const isActive = activeSection === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNavClick(item.id)}
                    className={classNames(
                      'group relative flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors text-left w-full border-0 outline-none',
                      isActive
                        ? 'bg-gradient-to-r from-[#345B63]/50 to-[#345B63]/20 text-[#D4ECDD] font-semibold border-l-2! border-[#D4ECDD]! shadow-xs'
                        : 'bg-transparent text-[#95b8b2] hover:bg-[#345B63]/25 hover:text-[#F8FFFE]',
                      collapsed && 'justify-center px-0',
                    )}
                    title={collapsed ? item.label : undefined}
                  >
                    <div
                      className={classNames(
                        item.icon,
                        'text-base shrink-0 transition-colors',
                        isActive ? 'text-[#D4ECDD]' : 'text-[#7ea39e] group-hover:text-[#F8FFFE]',
                      )}
                    />

                    {!collapsed && <span className="truncate flex-1">{item.label}</span>}

                    {!collapsed && item.badge !== undefined && (
                      <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-[#345B63]/60 text-[#D4ECDD] font-medium">
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          </div>

          {/* Optional Inline History / Explorer Pane */}
          {showHistoryPane && !collapsed && (
            <div className="px-2.5 py-2 border-t border-[#1e343d] max-h-[260px] overflow-y-auto orix-scrollbar">
              <div className="flex items-center justify-between pb-1.5 px-2">
                <span className="text-[10px] font-bold uppercase tracking-wider text-[#6c8c92]">
                  Recent Projects
                </span>
                <Link
                  to="/studio"
                  className="text-[10px] font-semibold text-[#D4ECDD] hover:underline flex items-center gap-0.5"
                >
                  <div className="i-ph:plus text-xs" />
                  New
                </Link>
              </div>

              <div className="px-1 pb-2">
                <div className="relative">
                  <div className="i-ph:magnifying-glass text-xs text-[#6c8c92] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    aria-label="Filter projects"
                    placeholder="Filter projects..."
                    onChange={handleSearchChange}
                    className="w-full rounded-md border border-[#1e343d] bg-[#0b1724] pl-7 pr-2.5 py-1 text-xs text-[#F8FFFE] placeholder-[#6c8c92] outline-none focus:border-[#345B63]"
                  />
                </div>
              </div>

              {historyList.length === 0 ? (
                <div className="px-2 py-3 text-xs text-[#7ea39e] text-center">
                  No previous sessions yet
                </div>
              ) : filteredHistory.length === 0 ? (
                <div className="px-2 py-3 text-xs text-[#7ea39e] text-center">
                  No matching projects
                </div>
              ) : (
                <div className="flex flex-col gap-0.5">
                  {filteredHistory.slice(0, 10).map((chat) => {
                    const isSelected = currentChatId === chat.id;
                    return (
                      <Link
                        key={chat.id}
                        to={`/chat/${chat.urlId || chat.id}`}
                        className={classNames(
                          'flex items-center justify-between rounded-md px-2 py-1.5 text-xs truncate transition-colors group',
                          isSelected
                            ? 'bg-[#345B63]/40 text-[#D4ECDD] font-medium'
                            : 'text-[#95b8b2] hover:bg-[#345B63]/25 hover:text-[#F8FFFE]',
                        )}
                      >
                        <span className="truncate flex-1">{chat.description || 'Untitled project'}</span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setDeleteDialogItem(chat);
                          }}
                          className="opacity-0 group-hover:opacity-100 p-0.5 hover:text-red-400 transition-opacity"
                          title="Delete chat"
                        >
                          <div className="i-ph:trash text-xs" />
                        </button>
                      </Link>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Bottom Section: Plan / Usage Card & Account */}
        <div className="p-2.5 border-t border-[#1e343d] dark:border-[#2B414B] flex flex-col gap-2.5">
          {/* Credits & Account Summary Card */}
          {!collapsed && (
            <div className="rounded-xl border border-[rgba(52,91,99,0.5)] dark:border-[#2B414B] bg-gradient-to-br from-[#152D35]/95 to-[#112031]/95 dark:from-[#1B303B]/95 dark:to-[#101B2B]/95 p-3 shadow-md">
              <div className="flex items-center justify-between mb-1.5">
                <div className="flex items-center gap-1.5">
                  <div className="i-ph:coins text-sm text-[#D4ECDD]" />
                  <span className="font-semibold text-xs text-[#F8FFFE]">
                    ORIX Credits
                  </span>
                </div>
                {creditsState.configured && creditsState.account ? (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#D4ECDD] text-[#112031] shadow-xs">
                    {creditsState.account.balance.toFixed(2)}
                  </span>
                ) : (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-[#1B303B] text-[#95b8b2] border border-[#2B414B]">
                    {creditsState.loading
                      ? 'Loading'
                      : creditsState.error
                        ? 'Error'
                        : creditsState.configured
                          ? 'Pending'
                          : 'Unavailable'}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-[#95b8b2] leading-relaxed mb-2.5">
                {creditsState.configured && creditsState.account
                  ? `Reserved: ${creditsState.account.reservedBalance.toFixed(2)} · Spent: ${creditsState.account.lifetimeSpent.toFixed(2)}`
                  : creditsState.loading
                    ? 'Loading live AI credit balance...'
                    : creditsState.error
                      ? creditsState.error
                      : creditsState.configured
                        ? 'Credit account initializing. Open Usage & Account to refresh.'
                        : 'Connect Supabase database credentials to track live AI credit balances.'}
              </p>
              <Link
                to="/account"
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-gradient-to-r from-[#345B63] to-[#24454d] hover:from-[#3e6c75] hover:to-[#2e565f] dark:from-[#7DB7B0]/30 dark:to-[#345B63]/40 dark:hover:from-[#7DB7B0]/40 dark:hover:to-[#345B63]/60 text-[#F8FFFE] text-xs font-semibold py-1.5 px-3 transition-all shadow-sm border border-[rgba(212,236,221,0.2)] dark:border-[#7DB7B0]/30"
              >
                <span>Usage &amp; Account</span>
                <div className="i-ph:arrow-up-right text-xs" />
              </Link>
            </div>
          )}

          {/* Account & Settings Links */}
          <div>
            {!collapsed && (
              <div className="px-2 pb-1 text-[10px] font-bold tracking-wider uppercase text-[#6c8c92]">
                Other
              </div>
            )}
            <div className="flex flex-col gap-0.5">
              <button
                type="button"
                onClick={() => {
                  setSettingsInitialTab(undefined);
                  setIsSettingsOpen(true);
                }}
                className={classNames(
                  'flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs font-medium bg-transparent border-0 outline-none text-[#95b8b2] hover:bg-[#345B63]/25 hover:text-[#F8FFFE] transition-colors w-full text-left',
                  collapsed && 'justify-center px-0',
                )}
                title="Settings"
              >
                <div className="i-ph:gear text-base shrink-0 text-[#7ea39e]" />
                {!collapsed && <span>Settings</span>}
              </button>

              <button
                type="button"
                onClick={() => setIsDocumentationOpen(true)}
                className={classNames(
                  'flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs font-medium bg-transparent border-0 outline-none text-[#95b8b2] hover:bg-[#345B63]/25 hover:text-[#F8FFFE] transition-colors w-full text-left',
                  collapsed && 'justify-center px-0',
                )}
                title="Get Help & Documentation"
              >
                <div className="i-ph:question text-base shrink-0 text-[#7ea39e]" />
                {!collapsed && <span>Help &amp; Support</span>}
              </button>

              <Link
                to="/account"
                className={classNames(
                  'flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs font-medium bg-transparent border-0 outline-none text-[#95b8b2] hover:bg-[#345B63]/25 hover:text-[#F8FFFE] transition-colors w-full',
                  collapsed && 'justify-center px-0',
                )}
                title="User Account"
              >
                <div className="i-ph:user-circle text-base shrink-0 text-[#7ea39e]" />
                {!collapsed && (
                  <span className="truncate flex-1">
                    {profile.username || 'Account'}
                  </span>
                )}
              </Link>

              <Form method="post" action="/auth/logout" className="w-full">
                <input type="hidden" name="redirectTo" value="/" />
                <button
                  type="submit"
                  className={classNames(
                    'flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs font-medium bg-transparent border-0 outline-none text-[#95b8b2] hover:bg-[#345B63]/25 hover:text-[#F8FFFE] transition-colors w-full text-left',
                    collapsed && 'justify-center px-0',
                  )}
                  title="Sign out"
                >
                  <div className="i-ph:sign-out text-base shrink-0 text-[#7ea39e]" />
                  {!collapsed && <span>Sign out</span>}
                </button>
              </Form>
            </div>
          </div>
        </div>
      </aside>

      {/* Delete Confirmation Dialog */}
      <DialogRoot open={deleteDialogItem !== null}>
        {deleteDialogItem && (
          <Dialog
            onClose={() => setDeleteDialogItem(null)}
            className="p-6 max-w-sm rounded-xl bg-[var(--orix-bg-surface)] border border-[var(--orix-border)] shadow-lg"
          >
            <DialogTitle className="text-base font-semibold text-[var(--orix-text-primary)]">
              Delete Project
            </DialogTitle>
            <DialogDescription className="mt-2 text-xs text-[var(--orix-text-secondary)] leading-relaxed">
              Are you sure you want to delete &ldquo;{deleteDialogItem.description}&rdquo;? This cannot be undone.
            </DialogDescription>
            <div className="flex justify-end gap-2 mt-4">
              <DialogButton
                type="secondary"
                onClick={() => setDeleteDialogItem(null)}
              >
                Cancel
              </DialogButton>
              <DialogButton
                type="danger"
                onClick={() => {
                  const item = deleteDialogItem;
                  setDeleteDialogItem(null);
                  handleDeleteChat(item);
                }}
              >
                Delete
              </DialogButton>
            </div>
          </Dialog>
        )}
      </DialogRoot>

      {/* Lazy ControlPanel (Settings) */}
      {isSettingsOpen && (
        <Suspense fallback={null}>
          <LazyControlPanel
            open={isSettingsOpen}
            onClose={() => setIsSettingsOpen(false)}
            initialTab={settingsInitialTab}
          />
        </Suspense>
      )}

      {/* Documentation Panel (Help) */}
      <DocumentationPanel
        open={isDocumentationOpen}
        onClose={() => setIsDocumentationOpen(false)}
      />
    </>
  );
};
