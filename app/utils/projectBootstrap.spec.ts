import { describe, expect, it } from 'vitest';
import {
  formatBootstrapInstallError,
  hasRootIndexHtml,
  shouldBootstrapProject,
  type ProjectBootstrapState,
} from './projectBootstrap';

function makeReadyState(overrides: Partial<ProjectBootstrapState> = {}): ProjectBootstrapState {
  return {
    packageJsonContent: JSON.stringify({ name: 'demo', scripts: { dev: 'vite' } }),
    hasRootIndexHtml: false,
    isStreaming: false,
    hasPendingContinuation: false,
    isTurnActive: false,
    endedWithError: false,
    endedWithBudgetExceeded: false,
    hasReadyPreview: false,
    hasRunningDevServer: false,
    hasRunningInstall: false,
    hasRunningStaticServer: false,
    hasNodeModules: false,
    lastInstalledPackageJson: undefined,
    ...overrides,
  };
}

describe('shouldBootstrapProject', () => {
  it('returns install-and-dev when package.json exists, turn finished, nothing is running, and node_modules is missing', () => {
    expect(shouldBootstrapProject(makeReadyState())).toBe('install-and-dev');
  });

  it('returns install-and-dev when node_modules exists but package.json changed since last install', () => {
    expect(
      shouldBootstrapProject(
        makeReadyState({
          hasNodeModules: true,
          lastInstalledPackageJson: JSON.stringify({ name: 'demo', dependencies: {} }),
          packageJsonContent: JSON.stringify({ name: 'demo', dependencies: { lucide: '^1.0.0' } }),
        }),
      ),
    ).toBe('install-and-dev');
  });

  it('returns dev-only when node_modules exists and package.json is unchanged since last install', () => {
    const pkg = JSON.stringify({ name: 'demo', scripts: { dev: 'vite' } });

    expect(
      shouldBootstrapProject(
        makeReadyState({
          hasNodeModules: true,
          packageJsonContent: pkg,
          lastInstalledPackageJson: pkg,
        }),
      ),
    ).toBe('dev-only');
  });

  it('returns dev-only when node_modules exists on disk and no install was needed yet', () => {
    expect(
      shouldBootstrapProject(
        makeReadyState({
          hasNodeModules: true,
          lastInstalledPackageJson: undefined,
        }),
      ),
    ).toBe('dev-only');
  });

  it('returns none when package.json and index.html are both absent', () => {
    expect(shouldBootstrapProject(makeReadyState({ packageJsonContent: undefined, hasRootIndexHtml: false }))).toBe(
      'none',
    );
    expect(shouldBootstrapProject(makeReadyState({ packageJsonContent: null, hasRootIndexHtml: false }))).toBe('none');
  });

  it('returns static-serve when only root index.html exists, turn finished, and no preview/server is active', () => {
    expect(shouldBootstrapProject(makeReadyState({ packageJsonContent: undefined, hasRootIndexHtml: true }))).toBe(
      'static-serve',
    );
  });

  it('prefers normal install/dev logic when both index.html and package.json exist', () => {
    expect(shouldBootstrapProject(makeReadyState({ hasRootIndexHtml: true }))).toBe('install-and-dev');
  });

  it('returns none for static projects when static server is running, preview is ready, or turn is active/pending', () => {
    expect(
      shouldBootstrapProject(
        makeReadyState({ packageJsonContent: undefined, hasRootIndexHtml: true, hasRunningStaticServer: true }),
      ),
    ).toBe('none');
    expect(
      shouldBootstrapProject(
        makeReadyState({ packageJsonContent: undefined, hasRootIndexHtml: true, hasReadyPreview: true }),
      ),
    ).toBe('none');
    expect(
      shouldBootstrapProject(
        makeReadyState({ packageJsonContent: undefined, hasRootIndexHtml: true, isTurnActive: true }),
      ),
    ).toBe('none');
    expect(
      shouldBootstrapProject(
        makeReadyState({ packageJsonContent: undefined, hasRootIndexHtml: true, hasPendingContinuation: true }),
      ),
    ).toBe('none');
  });

  it('returns install-and-dev when a static server was running and package.json is later added', () => {
    expect(
      shouldBootstrapProject(
        makeReadyState({
          hasRootIndexHtml: true,
          hasRunningStaticServer: true,
          hasReadyPreview: true,
        }),
      ),
    ).toBe('install-and-dev');
  });

  it('returns none while streaming, continuation is pending, or turn is still active', () => {
    expect(shouldBootstrapProject(makeReadyState({ isStreaming: true }))).toBe('none');
    expect(shouldBootstrapProject(makeReadyState({ hasPendingContinuation: true }))).toBe('none');
    expect(shouldBootstrapProject(makeReadyState({ isTurnActive: true }))).toBe('none');
  });

  it('returns none when a dev server is running, preview is ready, or install is already running', () => {
    expect(shouldBootstrapProject(makeReadyState({ hasRunningDevServer: true }))).toBe('none');
    expect(shouldBootstrapProject(makeReadyState({ hasReadyPreview: true }))).toBe('none');
    expect(shouldBootstrapProject(makeReadyState({ hasRunningInstall: true }))).toBe('none');
  });

  it('returns none when the turn ended with an error or budget_exceeded', () => {
    expect(shouldBootstrapProject(makeReadyState({ endedWithError: true }))).toBe('none');
    expect(shouldBootstrapProject(makeReadyState({ endedWithBudgetExceeded: true }))).toBe('none');
  });
});

describe('formatBootstrapInstallError', () => {
  it('strips ANSI codes and surfaces the last lines of install output clearly', () => {
    const output = [
      '\x1b[32madded 12 packages\x1b[0m',
      'line 2',
      'npm ERR! code ERESOLVE',
      'npm ERR! Could not resolve dependency: react@19',
    ].join('\n');

    const result = formatBootstrapInstallError('npm install --no-audit --no-fund', 1, output);

    expect(result.title).toContain('Install');
    expect(result.description).toContain('npm ERR! code ERESOLVE');
    expect(result.description).toContain('npm ERR! Could not resolve dependency: react@19');
    expect(result.description).not.toContain('\x1b[');
    expect(result.content).toContain('npm install --no-audit --no-fund');
  });
});

describe('hasRootIndexHtml', () => {
  it('detects root index.html only and ignores nested html files', () => {
    expect(
      hasRootIndexHtml({ '/home/project/index.html': { type: 'file', content: '<h1>Hi</h1>', isBinary: false } }),
    ).toBe(true);
    expect(
      hasRootIndexHtml({ '/home/project/sub/index.html': { type: 'file', content: '<h1>Sub</h1>', isBinary: false } }),
    ).toBe(false);
  });
});
