import { atom } from 'nanostores';
import { logStore } from './logs';
import { getThemeMode as getBaseThemeMode, THEMES, type Theme as BaseTheme } from '~/types/theme';

export type Theme = BaseTheme | 'system';

export const kTheme = 'bolt_theme';

export const DEFAULT_THEME: Theme = 'dark';

export const themeStore = atom<Theme>(initStore());

function isTheme(value: string | null): value is Theme {
  return value === 'dark' || value === 'light' || value === 'system' || THEMES.some(({ id }) => id === value);
}

export function getThemeMode(theme: Theme | string): 'light' | 'dark' {
  if (theme === 'system') {
    if (typeof window !== 'undefined' && window.matchMedia) {
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }

    return 'dark';
  }

  return getBaseThemeMode(theme);
}

export function themeIsDark(): boolean {
  return getThemeMode(themeStore.get()) === 'dark';
}

function initStore(): Theme {
  if (typeof window !== 'undefined') {
    try {
      const storedTheme = localStorage.getItem(kTheme);

      if (isTheme(storedTheme)) {
        return storedTheme;
      }

      const themeAttribute = document.documentElement?.getAttribute('data-theme');

      if (themeAttribute === 'dark' || themeAttribute === 'light') {
        return themeAttribute;
      }
    } catch {}
  }

  return DEFAULT_THEME;
}

export function toggleTheme() {
  const currentTheme = themeStore.get();
  const currentMode = getThemeMode(currentTheme);
  const targetMode = currentMode === 'dark' ? 'light' : 'dark';

  setTheme(targetMode);
}

export function setTheme(newTheme: Theme) {
  // Update the theme store
  themeStore.set(newTheme);

  // Update localStorage
  localStorage.setItem(kTheme, newTheme);

  const resolvedMode = getThemeMode(newTheme);
  localStorage.setItem(`bolt_theme_${resolvedMode}`, resolvedMode);

  // Update the HTML attributes
  const root = document.querySelector('html');

  if (root) {
    root.setAttribute('data-theme', resolvedMode);
    root.setAttribute('data-color-theme', newTheme === 'system' ? resolvedMode : newTheme);
  }

  // Update user profile if it exists
  try {
    const userProfile = localStorage.getItem('bolt_user_profile');

    if (userProfile) {
      const profile = JSON.parse(userProfile);
      profile.theme = newTheme;
      localStorage.setItem('bolt_user_profile', JSON.stringify(profile));
    }
  } catch (error) {
    console.error('Error updating user profile theme:', error);
  }

  logStore.logSystem(`Theme changed to ${newTheme} (${resolvedMode})`);
}

// Client-side listener for system preference changes
if (typeof window !== 'undefined' && window.matchMedia) {
  const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');

  const handleSystemChange = (e: MediaQueryListEvent) => {
    if (themeStore.get() === 'system') {
      const resolvedMode = e.matches ? 'dark' : 'light';
      const root = document.querySelector('html');

      if (root) {
        root.setAttribute('data-theme', resolvedMode);
        root.setAttribute('data-color-theme', resolvedMode);
      }

      logStore.logSystem(`System color scheme changed to ${resolvedMode}`);
    }
  };

  try {
    mediaQuery.addEventListener('change', handleSystemChange);
  } catch {
    // Fallback for older browsers
    mediaQuery.addListener?.(handleSystemChange);
  }
}
