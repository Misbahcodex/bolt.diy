import { useStore } from '@nanostores/react';
import React, { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { Form, Link } from 'react-router';
import { toast } from 'react-toastify';
import type { TabType } from '~/components/@settings/core/types';
import { Dialog, DialogButton, DialogDescription, DialogRoot, DialogTitle } from '~/components/ui/Dialog';
import { DocumentationPanel } from '~/components/ui/DocumentationPanel';
import { isManagedAiUiEnabled } from '~/lib/ai/managed-mode';
import { useSearchFilter } from '~/lib/hooks/useSearchFilter';
import { db, deleteById, getAll, chatId, type ChatHistoryItem } from '~/lib/persistence';
import { deleteCloudProject, fetchCloudProjects } from '~/lib/persistence/cloudSync';
import { creditsStore, fetchCreditsSummary } from '~/lib/stores/credits';
import { profileStore } from '~/lib/stores/profile';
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
      const localItems = db ? (await getAll(db).catch(() => [])).filter((item) => item.urlId && item.description) : [];

      const cloudRes = await fetchCloudProjects();
      const knownIds = new Set<string>();

      for (const item of localItems) {
        knownIds.add(item.id);

        if (item.urlId) {
          knownIds.add(item.urlId);
        }
      }

      const cloudOnlyItems: ChatHistoryItem[] = cloudRes.projects
        .filter(
          (cp) =>
            !knownIds.has(cp.id) && !(cp.localId && knownIds.has(cp.localId)) && !(cp.urlId && knownIds.has(cp.urlId)),
        )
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
      if (!db) {
        return;
      }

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

    // Managed mode: hide Extensions (MCP tools) entry until per-request connector architecture is implemented.
    ...(!isManagedAiUiEnabled()
      ? [
          {
            id: 'extensions' as OrixNavSection,
            label: 'Extensions',
            icon: 'i-ph:puzzle-piece',
          },
        ]
      : []),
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
          'bg-[var(--orix-panel)] border-r border-[var(--orix-border)] text-[var(--orix-text)]',
          collapsed ? 'w-[64px]' : 'w-[230px]',
          'fixed lg:relative inset-y-0 left-0',
          isMobileOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0',
        )}
      >
        {/* Top Brand Header */}
        <div>
          <div className="flex items-center justify-between h-14 px-4 border-b border-[var(--orix-border)]">
            <Link
              to="/studio"
              className="flex items-center gap-2.5 overflow-hidden group focus-visible:outline-none"
              title="ORIX Studio"
            >
              {/* ORIX Geometric Prism Icon */}
              <div className="w-7 h-7 rounded-[var(--orix-radius-control)] bg-[var(--orix-raised)] border border-[var(--orix-border)] flex items-center justify-center text-[var(--orix-accent)] shrink-0 shadow-sm group-hover:border-[var(--orix-accent)] transition-all">
                <div className="i-ph:sparkle-fill text-sm text-[var(--orix-accent)]" />
              </div>

              {!collapsed && (
                <div className="flex flex-col truncate">
                  <span className="font-bold text-sm tracking-tight text-[var(--orix-text)]">ORIX Studio</span>
                </div>
              )}
            </Link>

            {/* Collapse / Expand Toggle Button */}
            <button
              type="button"
              onClick={onToggleCollapse}
              className={classNames(
                'p-1.5 rounded-[var(--orix-radius-control)] text-[var(--orix-text-muted)] hover:text-[var(--orix-text)] hover:bg-[var(--orix-raised)] transition-colors bg-transparent border-0',
                collapsed && 'mx-auto',
              )}
              title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            >
              <div
                className={classNames('text-lg', collapsed ? 'i-ph:sidebar-simple' : 'i-ph:sidebar-simple-duotone')}
              />
            </button>
          </div>

          {/* Navigation Section */}
          <div className="px-2.5 py-3">
            {!collapsed && <div className="px-2 pb-1.5 text-xs font-medium text-[var(--orix-text-muted)]">Menu</div>}

            <nav className="flex flex-col gap-0.5">
              {navItems.map((item) => {
                const isActive = activeSection === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNavClick(item.id)}
                    className={classNames(
                      'group relative flex items-center gap-2.5 rounded-[var(--orix-radius-control)] px-2.5 py-2 text-xs font-medium transition-colors text-left w-full border-0 outline-none',
                      isActive
                        ? 'bg-[var(--orix-accent-soft)] text-[var(--orix-text)] font-semibold border-l-2! border-[var(--orix-accent)]!'
                        : 'bg-transparent text-[var(--orix-text-muted)] hover:bg-[var(--orix-raised)] hover:text-[var(--orix-text)]',
                      collapsed && 'justify-center px-0',
                    )}
                    title={collapsed ? item.label : undefined}
                  >
                    <div
                      className={classNames(
                        item.icon,
                        'text-base shrink-0 transition-colors',
                        isActive
                          ? 'text-[var(--orix-accent)]'
                          : 'text-[var(--orix-text-muted)] group-hover:text-[var(--orix-text)]',
                      )}
                    />

                    {!collapsed && <span className="truncate flex-1">{item.label}</span>}

                    {!collapsed && item.badge !== undefined && (
                      <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-[var(--orix-accent-soft)] text-[var(--orix-accent)] font-medium">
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
            <div className="px-2.5 py-2 border-t border-[var(--orix-border)] max-h-[260px] overflow-y-auto orix-scrollbar">
              <div className="flex items-center justify-between pb-1.5 px-2">
                <span className="text-xs font-medium text-[var(--orix-text-muted)]">Recent projects</span>
                <Link
                  to="/studio"
                  className="text-xs font-semibold text-[var(--orix-accent)] hover:underline flex items-center gap-0.5"
                >
                  <div className="i-ph:plus text-xs" />
                  New
                </Link>
              </div>

              <div className="px-1 pb-2">
                <div className="relative">
                  <div className="i-ph:magnifying-glass text-xs text-[var(--orix-text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    aria-label="Filter projects"
                    placeholder="Filter projects..."
                    onChange={handleSearchChange}
                    className="w-full rounded-[var(--orix-radius-control)] border border-[var(--orix-border)] bg-[var(--orix-bg)] pl-7 pr-2.5 py-1 text-xs text-[var(--orix-text)] placeholder-[var(--orix-text-muted)] outline-none focus:border-[var(--orix-accent)]"
                  />
                </div>
              </div>

              {historyList.length === 0 ? (
                <div className="px-2 py-3 text-xs text-[var(--orix-text-muted)] text-center">
                  No previous sessions yet
                </div>
              ) : filteredHistory.length === 0 ? (
                <div className="px-2 py-3 text-xs text-[var(--orix-text-muted)] text-center">No matching projects</div>
              ) : (
                <div className="flex flex-col gap-0.5">
                  {filteredHistory.slice(0, 10).map((chat) => {
                    const isSelected = currentChatId === chat.id;
                    return (
                      <Link
                        key={chat.id}
                        to={`/chat/${chat.urlId || chat.id}`}
                        className={classNames(
                          'flex items-center justify-between rounded-[var(--orix-radius-control)] px-2 py-1.5 text-xs truncate transition-colors group',
                          isSelected
                            ? 'bg-[var(--orix-accent-soft)] text-[var(--orix-text)] font-medium'
                            : 'text-[var(--orix-text-muted)] hover:bg-[var(--orix-raised)] hover:text-[var(--orix-text)]',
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
                          className="opacity-0 group-hover:opacity-100 p-0.5 hover:text-[var(--orix-error)] transition-opacity"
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
        <div className="p-2.5 border-t border-[var(--orix-border)] flex flex-col gap-2.5">
          {/* Credits & Account Summary Card */}
          {!collapsed && (
            <div className="rounded-[var(--orix-radius-panel)] border border-[var(--orix-border)] bg-[var(--orix-raised)] p-3">
              <div className="flex items-center justify-between mb-1.5">
                <div className="flex items-center gap-1.5">
                  <div className="i-ph:coins text-sm text-[var(--orix-accent)]" />
                  <span className="font-semibold text-xs text-[var(--orix-text)]">ORIX Credits</span>
                </div>
                {creditsState.configured && creditsState.account ? (
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--orix-accent)] text-[var(--orix-on-accent)]">
                    {creditsState.account.balance.toFixed(2)}
                  </span>
                ) : (
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--orix-panel)] text-[var(--orix-text-muted)] border border-[var(--orix-border)]">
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
              <p className="text-[11px] text-[var(--orix-text-muted)] leading-relaxed mb-2.5">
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
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-[var(--orix-radius-control)] bg-[var(--orix-panel)] hover:border-[var(--orix-accent)] text-[var(--orix-text)] text-xs font-semibold py-1.5 px-3 transition-all border border-[var(--orix-border)]"
              >
                <span>Usage &amp; Account</span>
                <div className="i-ph:arrow-up-right text-xs" />
              </Link>
            </div>
          )}

          {/* Account & Settings Links */}
          <div>
            {!collapsed && <div className="px-2 pb-1 text-xs font-medium text-[var(--orix-text-muted)]">Other</div>}
            <div className="flex flex-col gap-0.5">
              <button
                type="button"
                onClick={() => {
                  setSettingsInitialTab(undefined);
                  setIsSettingsOpen(true);
                }}
                className={classNames(
                  'flex items-center gap-2.5 rounded-[var(--orix-radius-control)] px-2.5 py-1.5 text-xs font-medium bg-transparent border-0 outline-none text-[var(--orix-text-muted)] hover:bg-[var(--orix-raised)] hover:text-[var(--orix-text)] transition-colors w-full text-left',
                  collapsed && 'justify-center px-0',
                )}
                title="Settings"
              >
                <div className="i-ph:gear text-base shrink-0 text-[var(--orix-text-muted)]" />
                {!collapsed && <span>Settings</span>}
              </button>

              <button
                type="button"
                onClick={() => setIsDocumentationOpen(true)}
                className={classNames(
                  'flex items-center gap-2.5 rounded-[var(--orix-radius-control)] px-2.5 py-1.5 text-xs font-medium bg-transparent border-0 outline-none text-[var(--orix-text-muted)] hover:bg-[var(--orix-raised)] hover:text-[var(--orix-text)] transition-colors w-full text-left',
                  collapsed && 'justify-center px-0',
                )}
                title="Get Help & Documentation"
              >
                <div className="i-ph:question text-base shrink-0 text-[var(--orix-text-muted)]" />
                {!collapsed && <span>Help &amp; Support</span>}
              </button>

              <Link
                to="/account"
                className={classNames(
                  'flex items-center gap-2.5 rounded-[var(--orix-radius-control)] px-2.5 py-1.5 text-xs font-medium bg-transparent border-0 outline-none text-[var(--orix-text-muted)] hover:bg-[var(--orix-raised)] hover:text-[var(--orix-text)] transition-colors w-full',
                  collapsed && 'justify-center px-0',
                )}
                title="User Account"
              >
                <div className="i-ph:user-circle text-base shrink-0 text-[var(--orix-text-muted)]" />
                {!collapsed && <span className="truncate flex-1">{profile.username || 'Account'}</span>}
              </Link>

              <Form method="post" action="/auth/logout" className="w-full">
                <input type="hidden" name="redirectTo" value="/" />
                <button
                  type="submit"
                  className={classNames(
                    'flex items-center gap-2.5 rounded-[var(--orix-radius-control)] px-2.5 py-1.5 text-xs font-medium bg-transparent border-0 outline-none text-[var(--orix-text-muted)] hover:bg-[var(--orix-raised)] hover:text-[var(--orix-text)] transition-colors w-full text-left',
                    collapsed && 'justify-center px-0',
                  )}
                  title="Sign out"
                >
                  <div className="i-ph:sign-out text-base shrink-0 text-[var(--orix-text-muted)]" />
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
              <DialogButton type="secondary" onClick={() => setDeleteDialogItem(null)}>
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
      <DocumentationPanel open={isDocumentationOpen} onClose={() => setIsDocumentationOpen(false)} />
    </>
  );
};
