import { useStore } from '@nanostores/react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { memo, useEffect, useState } from 'react';
import { getThemeMode, setTheme, themeStore, type Theme } from '~/lib/stores/theme';
import { classNames } from '~/utils/classNames';

interface ThemeSwitchProps {
  className?: string;
}

export const ThemeSwitch = memo(({ className }: ThemeSwitchProps) => {
  const theme = useStore(themeStore);
  const [domLoaded, setDomLoaded] = useState(false);

  useEffect(() => {
    setDomLoaded(true);
  }, []);

  if (!domLoaded) {
    return (
      <div
        className={classNames(
          'w-8 h-8 rounded-lg border border-[var(--orix-border)] bg-transparent',
          className,
        )}
      />
    );
  }

  const resolvedMode = getThemeMode(theme);
  const isSystem = theme === 'system';

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          className={classNames(
            'p-1.5 rounded-lg border border-[var(--orix-border)] text-[var(--orix-text-secondary)] hover:text-[var(--orix-text-primary)] hover:bg-[var(--orix-border-subtle)] transition-colors flex items-center justify-center relative focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--orix-rich-teal)]',
            className,
          )}
          title={`Theme: ${isSystem ? 'System (' + resolvedMode + ')' : resolvedMode === 'dark' ? 'Dark' : 'Light'}`}
          aria-label="Switch Theme"
        >
          {isSystem ? (
            <div className="i-ph:desktop text-base text-[var(--orix-text-secondary)]" />
          ) : resolvedMode === 'dark' ? (
            <div className="i-ph:moon text-base text-[var(--orix-rich-teal)]" />
          ) : (
            <div className="i-ph:sun text-base text-[var(--orix-text-secondary)]" />
          )}
        </button>
      </DropdownMenu.Trigger>

      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className={classNames(
            'z-[250] min-w-[150px] p-1 rounded-xl shadow-lg border border-[var(--orix-border)] bg-[var(--orix-bg-surface)] text-[var(--orix-text-primary)] text-xs animate-in fade-in-0 zoom-in-95',
          )}
          sideOffset={6}
          align="end"
        >
          {/* Light Mode Option */}
          <DropdownMenu.Item
            className={classNames(
              'flex items-center justify-between px-3 py-2 rounded-lg cursor-pointer transition-colors focus:outline-none select-none',
              theme === 'light'
                ? 'bg-[var(--orix-pale-jade-light)] text-[var(--orix-text-primary)] font-semibold'
                : 'text-[var(--orix-text-secondary)] hover:bg-[var(--orix-border-subtle)] hover:text-[var(--orix-text-primary)]',
            )}
            onSelect={() => setTheme('light')}
          >
            <div className="flex items-center gap-2">
              <div className="i-ph:sun text-sm text-[var(--orix-text-primary)]" />
              <span>Light Mode</span>
            </div>
            {theme === 'light' && <div className="i-ph:check text-xs text-[var(--orix-rich-teal)]" />}
          </DropdownMenu.Item>

          {/* Dark Mode Option */}
          <DropdownMenu.Item
            className={classNames(
              'flex items-center justify-between px-3 py-2 rounded-lg cursor-pointer transition-colors focus:outline-none select-none',
              theme === 'dark'
                ? 'bg-[var(--orix-pale-jade-light)] text-[var(--orix-text-primary)] font-semibold'
                : 'text-[var(--orix-text-secondary)] hover:bg-[var(--orix-border-subtle)] hover:text-[var(--orix-text-primary)]',
            )}
            onSelect={() => setTheme('dark')}
          >
            <div className="flex items-center gap-2">
              <div className="i-ph:moon text-sm text-[var(--orix-text-primary)]" />
              <span>Dark Mode</span>
            </div>
            {theme === 'dark' && <div className="i-ph:check text-xs text-[var(--orix-rich-teal)]" />}
          </DropdownMenu.Item>

          {/* System Option */}
          <DropdownMenu.Item
            className={classNames(
              'flex items-center justify-between px-3 py-2 rounded-lg cursor-pointer transition-colors focus:outline-none select-none',
              isSystem
                ? 'bg-[var(--orix-pale-jade-light)] text-[var(--orix-text-primary)] font-semibold'
                : 'text-[var(--orix-text-secondary)] hover:bg-[var(--orix-border-subtle)] hover:text-[var(--orix-text-primary)]',
            )}
            onSelect={() => setTheme('system')}
          >
            <div className="flex items-center gap-2">
              <div className="i-ph:desktop text-sm text-[var(--orix-text-secondary)]" />
              <span>System</span>
            </div>
            {isSystem && <div className="i-ph:check text-xs text-[var(--orix-rich-teal)]" />}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
});
