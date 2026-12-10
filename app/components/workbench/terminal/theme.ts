import type { ITheme } from '@xterm/xterm';

export function getTerminalTheme(overrides?: ITheme): ITheme {
  const style = typeof document !== 'undefined' ? getComputedStyle(document.documentElement) : undefined;
  const cssVar = (token: string, fallback?: string) => style?.getPropertyValue(token).trim() || fallback;

  return {
    cursor: cssVar('--bolt-elements-terminal-cursorColor', '#34D1B6'),
    cursorAccent: cssVar('--bolt-elements-terminal-cursorColorAccent', '#062421'),
    foreground: cssVar('--bolt-elements-terminal-textColor', '#E6F1EF'),
    background: cssVar('--bolt-elements-terminal-backgroundColor', '#0E1A1F'),
    selectionBackground: cssVar('--bolt-elements-terminal-selection-backgroundColor', 'rgba(52, 209, 182, 0.22)'),
    selectionForeground: cssVar('--bolt-elements-terminal-selection-textColor', '#E6F1EF'),
    selectionInactiveBackground: cssVar('--bolt-elements-terminal-selection-backgroundColorInactive', '#1A2E36'),
    scrollbarSliderBackground: cssVar('--modern-scrollbar-thumb-background'),
    scrollbarSliderHoverBackground: cssVar('--modern-scrollbar-thumb-backgroundHover'),
    scrollbarSliderActiveBackground: cssVar('--modern-scrollbar-thumb-backgroundHover'),

    // ansi escape code colors
    black: cssVar('--bolt-elements-terminal-color-black'),
    red: cssVar('--bolt-elements-terminal-color-red'),
    green: cssVar('--bolt-elements-terminal-color-green'),
    yellow: cssVar('--bolt-elements-terminal-color-yellow'),
    blue: cssVar('--bolt-elements-terminal-color-blue'),
    magenta: cssVar('--bolt-elements-terminal-color-magenta'),
    cyan: cssVar('--bolt-elements-terminal-color-cyan'),
    white: cssVar('--bolt-elements-terminal-color-white'),
    brightBlack: cssVar('--bolt-elements-terminal-color-brightBlack'),
    brightRed: cssVar('--bolt-elements-terminal-color-brightRed'),
    brightGreen: cssVar('--bolt-elements-terminal-color-brightGreen'),
    brightYellow: cssVar('--bolt-elements-terminal-color-brightYellow'),
    brightBlue: cssVar('--bolt-elements-terminal-color-brightBlue'),
    brightMagenta: cssVar('--bolt-elements-terminal-color-brightMagenta'),
    brightCyan: cssVar('--bolt-elements-terminal-color-brightCyan'),
    brightWhite: cssVar('--bolt-elements-terminal-color-brightWhite'),

    ...overrides,
  };
}
