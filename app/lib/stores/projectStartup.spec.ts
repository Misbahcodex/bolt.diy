import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  INSTALL_WATCHDOG_TIMEOUT_MS,
  markProjectStartupPhase,
  projectStartupState,
  resetProjectStartupState,
  START_WATCHDOG_TIMEOUT_MS,
  touchProjectStartupActivity,
  tryBeginProjectStartup,
} from './projectStartup';

describe('projectStartup watchdog and reset lifecycle', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetProjectStartupState(0);
  });

  afterEach(() => {
    resetProjectStartupState(0);
    vi.useRealTimers();
  });

  it('transitions installing state to failed with a warning after 6 minutes with no output', async () => {
    const warnSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    try {
      const claim = tryBeginProjectStartup({
        source: 'startRestoredProject',
        kind: 'install',
        command: 'npm install',
        generation: 1,
      });
      expect(claim.allowed).toBe(true);
      expect(projectStartupState.get().phase).toBe('installing');

      await vi.advanceTimersByTimeAsync(INSTALL_WATCHDOG_TIMEOUT_MS - 1_000);
      expect(projectStartupState.get().phase).toBe('installing');

      await vi.advanceTimersByTimeAsync(1_000);
      expect(projectStartupState.get().phase).toBe('failed');
      expect(projectStartupState.get().error).toMatch(/timed out/i);
      expect(warnSpy.mock.calls.some((args) => args.map(String).join(' ').toLowerCase().includes('timed out'))).toBe(
        true,
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('resets the watchdog timer when process output activity is recorded', async () => {
    tryBeginProjectStartup({
      source: 'startRestoredProject',
      kind: 'install',
      command: 'npm install',
      generation: 1,
    });

    await vi.advanceTimersByTimeAsync(INSTALL_WATCHDOG_TIMEOUT_MS - 10_000);
    expect(projectStartupState.get().phase).toBe('installing');

    touchProjectStartupActivity(1);

    await vi.advanceTimersByTimeAsync(20_000);
    expect(projectStartupState.get().phase).toBe('installing');

    await vi.advanceTimersByTimeAsync(INSTALL_WATCHDOG_TIMEOUT_MS);
    expect(projectStartupState.get().phase).toBe('failed');
  });

  it('transitions starting state to failed after 90 seconds with no port or output', async () => {
    tryBeginProjectStartup({
      source: 'post-turn-bootstrap',
      kind: 'dev',
      command: 'npm run dev',
      generation: 2,
    });
    expect(projectStartupState.get().phase).toBe('starting');

    await vi.advanceTimersByTimeAsync(START_WATCHDOG_TIMEOUT_MS - 500);
    expect(projectStartupState.get().phase).toBe('starting');

    await vi.advanceTimersByTimeAsync(500);
    expect(projectStartupState.get().phase).toBe('failed');
    expect(projectStartupState.get().error).toMatch(/90 seconds|port/i);
  });

  it('cancels pending watchdog when moving to running or resetting for a new project', async () => {
    tryBeginProjectStartup({
      source: 'startRestoredProject',
      kind: 'dev',
      command: 'npm run dev',
      generation: 3,
    });

    markProjectStartupPhase({
      phase: 'running',
      source: 'startRestoredProject',
      command: 'npm run dev',
      generation: 3,
    });

    await vi.advanceTimersByTimeAsync(START_WATCHDOG_TIMEOUT_MS + 5_000);
    expect(projectStartupState.get().phase).toBe('running');

    resetProjectStartupState(4);
    expect(projectStartupState.get()).toEqual({ phase: 'idle', generation: 4 });
  });
});
