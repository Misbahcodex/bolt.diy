import type { WebContainer, WebContainerProcess } from '@webcontainer/api';
import { describe, expect, it, vi } from 'vitest';
import { BoltShell } from './shell';
import { projectStartupState, resetProjectStartupState, tryBeginProjectStartup } from '~/lib/stores/projectStartup';
import type { ITerminal } from '~/types/terminal';

describe('BoltShell.stop', () => {
  it('interrupts the server and waits for its exit before completing a reset', async () => {
    const shell = new BoltShell();
    const input = vi.fn();
    const abort = vi.fn();

    let finishCommand!: () => void;

    const executionPrms = new Promise<void>((resolve) => {
      finishCommand = resolve;
    });

    vi.spyOn(shell, 'terminal', 'get').mockReturnValue({ input } as unknown as ITerminal);
    shell.executionState.set({ sessionId: 'old-chat', active: true, executionPrms, abort });

    let stopped = false;

    const stopping = shell.stop().then(() => {
      stopped = true;
    });

    await Promise.resolve();
    expect(abort).toHaveBeenCalledOnce();
    expect(input).toHaveBeenCalledWith('\x03');
    expect(stopped).toBe(false);

    finishCommand();
    await stopping;
    expect(stopped).toBe(true);
  });

  it('returns immediately when there is no active command', async () => {
    const shell = new BoltShell();
    await expect(shell.stop()).resolves.toBeUndefined();
  });

  it('does not interrupt the incoming chat when the outgoing session has already changed', async () => {
    const shell = new BoltShell();
    const input = vi.fn();
    const abort = vi.fn();

    vi.spyOn(shell, 'terminal', 'get').mockReturnValue({ input } as unknown as ITerminal);
    shell.executionState.set({ sessionId: 'incoming-chat', active: true, abort });

    await shell.stop('outgoing-chat');

    expect(input).not.toHaveBeenCalled();
    expect(abort).not.toHaveBeenCalled();
  });
});

async function initializedShell(
  onInput: (data: string, output: ReadableStreamDefaultController<string>) => void,
  wc: WebContainer = {} as WebContainer,
) {
  const shell = new BoltShell();

  let output!: ReadableStreamDefaultController<string>;

  const commandStream = new ReadableStream<string>({
    start(controller) {
      output = controller;
      output.enqueue('\x1b]654;interactive\x07');
    },
  });

  const input = vi.fn((data: string) => onInput(data, output));
  const terminal = { input, write: vi.fn() } as unknown as ITerminal;
  vi.spyOn(shell, 'newBoltShellProcess').mockResolvedValue({
    process: {} as WebContainerProcess,
    terminalStream: commandStream,
    commandStream,
    expoUrlStream: new ReadableStream<string>({ start: (controller) => controller.close() }),
  });
  await shell.init(wc, terminal);

  return { shell, input, output };
}

function createSpawnableWebContainer() {
  const spawned: Array<{
    command: string;
    kill: () => void;
    resolveExit: (code: number) => void;
    emitOutput: (chunk: string) => void;
  }> = [];

  const spawn = vi.fn(async (_bin: string, args: string[]) => {
    let controller!: ReadableStreamDefaultController<string>;
    let resolveExit!: (code: number) => void;

    const exit = new Promise<number>((resolve) => {
      resolveExit = resolve;
    });
    const kill = vi.fn(() => {
      try {
        controller.close();
      } catch {
        // already closed
      }

      resolveExit(130);
    });
    const output = new ReadableStream<string>({
      start(c) {
        controller = c;
      },
    });
    spawned.push({
      command: args[1] ?? '',
      kill,
      resolveExit,
      emitOutput: (chunk: string) => controller.enqueue(chunk),
    });

    return { output, exit, kill };
  });

  return { webcontainer: { spawn } as unknown as WebContainer, spawn, spawned };
}

describe('BoltShell command handoff', () => {
  it('stops a running dev server before a dependency-changing command runs', async () => {
    const abortServer = vi.fn();
    const { webcontainer, spawned } = createSpawnableWebContainer();

    const { shell } = await initializedShell((data, output) => {
      if (data === '\x03') {
        output.enqueue('\x1b]654;prompt\x07');
      } else if (data.startsWith('npm install') || data.startsWith('pnpm add')) {
        output.enqueue('installed\n\x1b]654;exit=1:0\x07\x1b]654;prompt\x07');
      }
    }, webcontainer);

    const server = shell.executeCommand('server', 'npm run dev', abortServer);
    await vi.waitFor(() => expect(spawned).toHaveLength(1));

    const install = shell.executeCommand('install', 'npm install');
    await expect(install).resolves.toEqual({ output: 'installed', exitCode: 0 });
    await expect(server).resolves.toMatchObject({ exitCode: 130 });
    expect(abortServer).toHaveBeenCalledOnce();
    expect(spawned[0].kill).toHaveBeenCalledOnce();
  });

  it('keeps the dev server alive when unrelated shell commands run in the regular session', async () => {
    const abortServer = vi.fn();
    const { webcontainer, spawned } = createSpawnableWebContainer();

    const { shell, input } = await initializedShell((data, output) => {
      if (data === '\x03') {
        output.enqueue('\x1b]654;prompt\x07');
      } else if (data === 'ls\n') {
        output.enqueue('index.html\nsrc\n\x1b]654;exit=1:0\x07\x1b]654;prompt\x07');
      } else if (data === 'git status\n') {
        output.enqueue('On branch main\n\x1b]654;exit=1:0\x07\x1b]654;prompt\x07');
      } else if (data === 'npm run build\n') {
        output.enqueue('built dist\n\x1b]654;exit=1:0\x07\x1b]654;prompt\x07');
      }
    }, webcontainer);

    const server = shell.executeCommand('server', 'npm run dev', abortServer);
    await vi.waitFor(() => expect(spawned).toHaveLength(1));

    await expect(shell.executeCommand('cmd1', 'ls')).resolves.toEqual({ output: 'index.html\nsrc', exitCode: 0 });
    await expect(shell.executeCommand('cmd2', 'git status')).resolves.toEqual({
      output: 'On branch main',
      exitCode: 0,
    });
    await expect(shell.executeCommand('cmd3', 'npm run build')).resolves.toEqual({
      output: 'built dist',
      exitCode: 0,
    });

    expect(abortServer).not.toHaveBeenCalled();
    expect(spawned[0].kill).not.toHaveBeenCalled();
    expect(input).not.toHaveBeenCalledWith('npm run dev\n');

    spawned[0].kill();
    await expect(server).resolves.toMatchObject({ exitCode: 130 });
  });

  it('restarts the running dev server when the same dev command is re-run', async () => {
    const abortFirst = vi.fn();
    const abortSecond = vi.fn();
    const { webcontainer, spawned } = createSpawnableWebContainer();

    const { shell } = await initializedShell((data, output) => {
      if (data === '\x03') {
        output.enqueue('\x1b]654;prompt\x07');
      }
    }, webcontainer);

    const first = shell.executeCommand('dev1', 'npm run dev', abortFirst);
    await vi.waitFor(() => expect(spawned).toHaveLength(1));

    const second = shell.executeCommand('dev2', 'npm run dev', abortSecond);
    await vi.waitFor(() => expect(spawned).toHaveLength(2));

    expect(abortFirst).toHaveBeenCalledOnce();
    expect(spawned[0].kill).toHaveBeenCalledOnce();
    await expect(first).resolves.toMatchObject({ exitCode: 130 });

    expect(abortSecond).not.toHaveBeenCalled();
    expect(spawned[1].kill).not.toHaveBeenCalled();

    spawned[1].kill();
    await expect(second).resolves.toMatchObject({ exitCode: 130 });
  });

  it('recognizes split OSC markers and preserves a following prompt for the next command', async () => {
    const { shell } = await initializedShell((data, output) => {
      if (data === '\x03') {
        output.enqueue('\x1b]654;pro');
        output.enqueue('mpt\x07');
      } else {
        output.enqueue('build failed\n\x1b]654;start\x07\x1b]654;exit=0:');
        output.enqueue('7\x07\x1b]654;prompt\x07');
      }
    });

    await expect(shell.executeCommand('build', 'npm run build')).resolves.toEqual({
      output: 'build failed',
      exitCode: 7,
    });
    await expect(shell.waitTillOscCode('prompt')).resolves.toMatchObject({ output: '\x1b]654;prompt\x07' });
  });

  it('does not launch a cancelled action after waiting for the outgoing server to exit', async () => {
    const cancellation = new AbortController();

    let serverRunning = false;

    const { shell, input } = await initializedShell((data, output) => {
      if (data === '\x03') {
        if (serverRunning) {
          cancellation.abort();
          output.enqueue('\x1b]654;exit=0:130\x07\x1b]654;prompt\x07');
        } else {
          output.enqueue('\x1b]654;prompt\x07');
        }
      } else if (data === 'npm run dev\n') {
        serverRunning = true;
      }
    });

    const server = shell.executeCommand('outgoing', 'npm run dev');
    await vi.waitFor(() => expect(shell.executionState.get()?.active).toBe(true));

    await expect(
      shell.executeCommand('cancelled', 'npm install', undefined, cancellation.signal),
    ).resolves.toBeUndefined();
    await server;
    expect(input).not.toHaveBeenCalledWith('npm install\n');
  });

  it('skips spawning a duplicate dev server when another startup source already holds the guard', async () => {
    const { webcontainer, spawn } = createSpawnableWebContainer();

    const { shell } = await initializedShell((data, output) => {
      if (data === '\x03') {
        output.enqueue('\x1b]654;prompt\x07');
      }
    }, webcontainer);

    const generation = projectStartupState.get().generation;
    resetProjectStartupState(generation);

    try {
      const claim = tryBeginProjectStartup({
        source: 'startRestoredProject',
        kind: 'dev',
        command: 'npm run dev',
        generation,
      });
      expect(claim.allowed).toBe(true);

      await expect(shell.executeCommand('dup', 'npm run dev')).resolves.toEqual({ output: '', exitCode: 0 });
      expect(spawn).not.toHaveBeenCalled();
    } finally {
      resetProjectStartupState(generation);
    }
  });
});
