import { atom } from 'nanostores';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { spawn, writeToBoltTerminal, toggleTerminal, readFile, saveFileContent, createFile } = vi.hoisted(() => ({
  spawn: vi.fn(),
  writeToBoltTerminal: vi.fn(),
  toggleTerminal: vi.fn(),
  readFile: vi.fn(),
  saveFileContent: vi.fn(),
  createFile: vi.fn(),
}));

vi.mock('~/lib/webcontainer', () => ({
  webcontainer: Promise.resolve({ spawn, workdir: '/home/project', fs: { readFile } }),
}));
vi.mock('~/lib/persistence/useChatHistory', () => ({ chatId: atom('wait-test') }));
vi.mock('~/lib/stores/workbench', () => ({
  workbenchStore: {
    projectGeneration: atom(1),
    previews: atom([]),
    files: atom({}),
    saveFileContent,
    createFile,
    isFolderLocked: () => ({ isLocked: false }),
    isFileLocked: () => ({ locked: false }),
    queueProjectMutation: (operation: () => Promise<unknown>) => operation(),
    waitForExecutionQueue: async () => undefined,
    toggleTerminal,
    writeToBoltTerminal,
  },
}));
vi.mock('./ripgrepClient', () => ({ searchWithRipgrep: vi.fn() }));

// Isolate wait-window timer leak checks from the persistent startup watchdog timer.
vi.mock('~/lib/stores/projectStartup', () => ({
  projectStartupState: {
    get: () => ({ phase: 'idle', generation: 1 }),
    set: vi.fn(),
    subscribe: () => () => undefined,
  },
  tryBeginProjectStartup: () => ({ allowed: true, decision: 'allow' }),
  markProjectStartupPhase: vi.fn(),
  touchProjectStartupActivity: vi.fn(),
  resetProjectStartupState: vi.fn(),
}));

import { closeProjectMcpBridge, createProjectMcpBridge } from './projectMcp';
import { workbenchStore } from '~/lib/stores/workbench';

interface FakeProcessController {
  pushOutput: (chunk: string) => void;
  finish: (exitCode: number) => void;
  kill: ReturnType<typeof vi.fn>;
  process: {
    output: ReadableStream<string>;
    exit: Promise<number>;
    kill: ReturnType<typeof vi.fn>;
  };
}

function createFakeProcess(): FakeProcessController {
  let streamController!: ReadableStreamDefaultController<string>;
  let resolveExit!: (code: number) => void;

  const exit = new Promise<number>((resolve) => {
    resolveExit = resolve;
  });

  const kill = vi.fn();

  const output = new ReadableStream<string>({
    start(controller) {
      streamController = controller;
    },
  });

  const pushOutput = (chunk: string) => {
    streamController.enqueue(chunk);
  };

  const finish = (exitCode: number) => {
    try {
      streamController.close();
    } catch {
      // stream already closed
    }

    resolveExit(exitCode);
  };

  return {
    pushOutput,
    finish,
    kill,
    process: { output, exit, kill },
  };
}

let bridge: Awaited<ReturnType<typeof createProjectMcpBridge>> | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  spawn.mockReset();
  writeToBoltTerminal.mockReset();
  toggleTerminal.mockReset();
  workbenchStore.previews.set([]);
});

afterEach(async () => {
  await closeProjectMcpBridge();
  await bridge?.close();
  bridge = undefined;
  workbenchStore.projectGeneration.set(workbenchStore.projectGeneration.get() + 1);
  workbenchStore.previews.set([]);
  vi.useRealTimers();
});

describe('command wait windows and output truncation', () => {
  it('returns exited immediately at 2s when a process exits before the cap', async () => {
    const fake = createFakeProcess();
    spawn.mockResolvedValueOnce(fake.process);
    bridge = await createProjectMcpBridge();

    let resolved = false;

    const promise = bridge
      .callTool('project_run_command', { command: 'npm install', purpose: 'install' })
      .then((res) => {
        resolved = true;
        return res;
      });

    await vi.advanceTimersByTimeAsync(1_999);
    expect(resolved).toBe(false);

    fake.pushOutput('installed 10 packages\n');
    fake.finish(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(resolved).toBe(true);

    const res = await promise;
    expect(res.structuredContent).toMatchObject({
      status: 'exited',
      exitCode: 0,
      output: 'installed 10 packages\n',
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('returns port-ready with URL and port at 5s when a dev command opens a port', async () => {
    const fake = createFakeProcess();
    spawn.mockResolvedValueOnce(fake.process);
    bridge = await createProjectMcpBridge();

    let resolved = false;

    const promise = bridge.callTool('project_run_command', { command: 'npm run dev', purpose: 'run' }).then((res) => {
      resolved = true;
      return res;
    });

    await vi.advanceTimersByTimeAsync(4_999);
    expect(resolved).toBe(false);

    fake.pushOutput('VITE v5 ready\n');
    workbenchStore.previews.set([{ port: 5173, ready: true, baseUrl: 'http://localhost:5173' }]);

    await vi.advanceTimersByTimeAsync(1);
    expect(resolved).toBe(true);

    const res = await promise;
    expect(res.structuredContent).toMatchObject({
      status: 'port-ready',
      port: 5173,
      url: 'http://localhost:5173',
      previewReady: true,
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('returns idle when an install prints output then stays quiet for 3s', async () => {
    const fake = createFakeProcess();
    spawn.mockResolvedValueOnce(fake.process);
    bridge = await createProjectMcpBridge();

    let resolved = false;

    const promise = bridge
      .callTool('project_run_command', { command: 'npm install', purpose: 'install' })
      .then((res) => {
        resolved = true;
        return res;
      });

    // Wait past launch microtasks, emit output at 1s, then quiet for 3s -> resolves at 4s (not 30s)
    await vi.advanceTimersByTimeAsync(1_000);
    expect(resolved).toBe(false);

    fake.pushOutput('resolving packages...\n');
    await vi.advanceTimersByTimeAsync(2_999);
    expect(resolved).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(resolved).toBe(true);

    const res = await promise;
    expect(res.structuredContent).toMatchObject({
      status: 'idle',
      output: 'resolving packages...\n',
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('returns timed-out at the cap for silent processes (30s install/build/test, 15s dev, 5s other)', async () => {
    const installProc = createFakeProcess();
    const devProc = createFakeProcess();
    const otherProc = createFakeProcess();
    spawn.mockResolvedValueOnce(installProc.process);
    spawn.mockResolvedValueOnce(devProc.process);
    spawn.mockResolvedValueOnce(otherProc.process);
    bridge = await createProjectMcpBridge();

    // 5s other
    let otherDone = false;

    const otherPromise = bridge
      .callTool('project_run_command', { command: 'node worker.js', purpose: 'other' })
      .then((r) => {
        otherDone = true;
        return r;
      });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(otherDone).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(otherDone).toBe(true);
    expect((await otherPromise).structuredContent).toMatchObject({ status: 'timed-out' });

    // 15s dev
    let devDone = false;

    const devPromise = bridge.callTool('project_run_command', { command: 'npm run dev', purpose: 'run' }).then((r) => {
      devDone = true;
      return r;
    });
    await vi.advanceTimersByTimeAsync(14_999);
    expect(devDone).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(devDone).toBe(true);
    expect((await devPromise).structuredContent).toMatchObject({ status: 'timed-out' });

    // 30s install/build/test
    let buildDone = false;

    const buildPromise = bridge
      .callTool('project_run_command', { command: 'npm run build', purpose: 'test' })
      .then((r) => {
        buildDone = true;
        return r;
      });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(buildDone).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(buildDone).toBe(true);
    expect((await buildPromise).structuredContent).toMatchObject({ status: 'timed-out' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('strips ANSI escape codes and truncates output to 4,000 chars with omitted notice while keeping full buffer', async () => {
    const fake = createFakeProcess();
    spawn.mockResolvedValueOnce(fake.process);
    bridge = await createProjectMcpBridge();

    const promise = bridge.callTool('project_run_command', { command: 'npm test', purpose: 'test' });

    const header = '\u001b[32mFIRST_LINE_MARKER\u001b[0m\n';
    const filler = 'A'.repeat(4_500);
    const tail = '\u001b[31mTAIL_MARKER\u001b[0m\n';
    fake.pushOutput(`${header}${filler}${tail}`);
    fake.finish(0);

    await vi.advanceTimersByTimeAsync(10);

    const res = await promise;
    const output = String((res.structuredContent as Record<string, unknown> | undefined)?.output ?? '');

    expect(output).not.toContain('\u001b[');
    expect(output.length).toBeLessThanOrEqual(4_000);
    expect(output).toMatch(/^\[output truncated, \d+ characters omitted\]\n/);
    expect(output).toContain('TAIL_MARKER');
    expect(output).not.toContain('FIRST_LINE_MARKER');
    expect((res.structuredContent as Record<string, unknown> | undefined)?.truncated).toBe(true);
  });

  it('keeps the full buffer across later project_get_process_output calls and waits up to 10s for new output, exit, or port', async () => {
    const fake = createFakeProcess();
    spawn.mockResolvedValueOnce(fake.process);
    bridge = await createProjectMcpBridge();

    const longPrefix = `${'X'.repeat(4_500)}\n`;
    fake.pushOutput(longPrefix);

    const initialPromise = bridge.callTool('project_run_command', { command: 'npm install', purpose: 'install' });
    await vi.advanceTimersByTimeAsync(3_000);

    const initial = await initialPromise;
    const initialData = initial.structuredContent as Record<string, unknown>;
    const processId = String(initialData.processId);

    expect(initialData.status).toBe('idle');
    expect(initialData.truncated).toBe(true);

    // Poll while silent: waits up to 10s cap -> timed-out
    let secondDone = false;

    const secondPromise = bridge.callTool('project_get_process_output', { processId }).then((res) => {
      secondDone = true;
      return res;
    });
    await vi.advanceTimersByTimeAsync(9_999);
    expect(secondDone).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(secondDone).toBe(true);

    const secondData = (await secondPromise).structuredContent as Record<string, unknown>;
    expect(secondData.status).toBe('timed-out');

    // Still carries the truncated full buffer tail (earlier 4,500 chars remain buffered, not cleared by first call)
    expect(String(secondData.output)).toContain('XXXX');
    expect(String(secondData.output)).toMatch(/^\[output truncated, \d+ characters omitted\]\n/);

    // Next poll sees new output then 3s idle -> returns idle cleanly without hitting 10s cap
    let thirdDone = false;

    const thirdPromise = bridge.callTool('project_get_process_output', { processId }).then((res) => {
      thirdDone = true;
      return res;
    });
    await vi.advanceTimersByTimeAsync(500);
    fake.pushOutput('\u001b[33mFINAL_LINE\u001b[0m\n');
    await vi.advanceTimersByTimeAsync(2_999);
    expect(thirdDone).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(thirdDone).toBe(true);

    const thirdData = (await thirdPromise).structuredContent as Record<string, unknown>;
    expect(thirdData.status).toBe('idle');
    expect(String(thirdData.output)).toContain('FINAL_LINE');
    expect(String(thirdData.output)).not.toContain('\u001b[');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('returns immediately from project_get_process_output when the process has already exited', async () => {
    const fake = createFakeProcess();
    fake.pushOutput('quick done\n');
    fake.finish(0);
    spawn.mockResolvedValueOnce(fake.process);
    bridge = await createProjectMcpBridge();

    const launched = await bridge.callTool('project_run_command', { command: 'echo hi' });
    const processId = String((launched.structuredContent as Record<string, unknown> | undefined)?.processId);

    // Zero timers advanced; polling must return immediately
    const polled = await bridge.callTool('project_get_process_output', { processId });
    expect(polled.structuredContent).toMatchObject({
      processId,
      status: 'exited',
      exitCode: 0,
      output: 'quick done\n',
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels the wait cleanly on abort without leaking timers', async () => {
    const fake = createFakeProcess();
    spawn.mockResolvedValueOnce(fake.process);
    bridge = await createProjectMcpBridge();

    const controller = new AbortController();

    const promise = bridge.callTool(
      'project_run_command',
      { command: 'npm install', purpose: 'install' },
      { signal: controller.signal },
    );

    await vi.advanceTimersByTimeAsync(500);
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    controller.abort(new DOMException('Stopped by user', 'AbortError'));
    await expect(promise).rejects.toThrow();

    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('handles two concurrent waits on different processes independently', async () => {
    const procA = createFakeProcess();
    const procB = createFakeProcess();
    spawn.mockResolvedValueOnce(procA.process);
    spawn.mockResolvedValueOnce(procB.process);
    bridge = await createProjectMcpBridge();

    let doneA = false;
    let doneB = false;

    const waitA = bridge.callTool('project_run_command', { command: 'npm run build', purpose: 'test' }).then((r) => {
      doneA = true;
      return r;
    });
    await vi.advanceTimersByTimeAsync(10);

    const waitB = bridge.callTool('project_run_command', { command: 'npm run dev', purpose: 'run' }).then((r) => {
      doneB = true;
      return r;
    });

    // At 1s: procA emits output and later goes idle at 4s; procB stays silent until port opens at 6s
    await vi.advanceTimersByTimeAsync(1_000);
    procA.pushOutput('building chunk\n');

    await vi.advanceTimersByTimeAsync(2_999);
    expect(doneA).toBe(false);
    expect(doneB).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(doneA).toBe(true);
    expect(doneB).toBe(false);
    expect((await waitA).structuredContent).toMatchObject({ status: 'idle' });

    await vi.advanceTimersByTimeAsync(2_000);
    workbenchStore.previews.set([{ port: 3000, ready: true, baseUrl: 'http://localhost:3000' }]);
    await vi.advanceTimersByTimeAsync(1);

    expect(doneB).toBe(true);
    expect((await waitB).structuredContent).toMatchObject({
      status: 'port-ready',
      port: 3000,
      url: 'http://localhost:3000',
    });
    expect(vi.getTimerCount()).toBe(0);
  });
});
