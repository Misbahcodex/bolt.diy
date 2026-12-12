import { atom } from 'nanostores';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { spawn, writeToBoltTerminal, toggleTerminal, readFile, saveFileContent, createFile } = vi.hoisted(() => {
  const disk = new Map<string, string>();

  const readFileMock = vi.fn(async (relativePath: string) => {
    const abs = relativePath.startsWith('/home/project')
      ? relativePath
      : `/home/project/${relativePath.replace(/^\/+/, '')}`;

    const value = disk.get(abs);

    if (value === undefined) {
      throw { code: 'ENOENT' };
    }

    return new TextEncoder().encode(value);
  });
  const saveFileContentMock = vi.fn(async (filePath: string, content: string) => {
    disk.set(filePath, content);
    readFileMock.mockResolvedValue(new TextEncoder().encode(content));

    return true;
  });
  const createFileMock = vi.fn(async (filePath: string, content: string) => {
    disk.set(filePath, content);
    readFileMock.mockResolvedValue(new TextEncoder().encode(content));

    return true;
  });

  return {
    spawn: vi.fn(),
    writeToBoltTerminal: vi.fn(),
    toggleTerminal: vi.fn(),
    readFile: readFileMock,
    saveFileContent: saveFileContentMock,
    createFile: createFileMock,
  };
});

vi.mock('~/lib/webcontainer', () => ({
  webcontainer: Promise.resolve({ spawn, workdir: '/home/project', fs: { readFile } }),
}));
vi.mock('~/lib/persistence/useChatHistory', () => ({ chatId: atom('command-test') }));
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

import {
  callProjectMcpTool,
  closeProjectMcpBridge,
  createProjectMcpBridge,
  getRestoredProjectErrorDetails,
  startRestoredProject,
} from './projectMcp';
import { projectStartupState, resetProjectStartupState, tryBeginProjectStartup } from '~/lib/stores/projectStartup';
import { workbenchStore } from '~/lib/stores/workbench';

let bridge: Awaited<ReturnType<typeof createProjectMcpBridge>> | undefined;

afterEach(async () => {
  await closeProjectMcpBridge();
  await bridge?.close();
  bridge = undefined;
  workbenchStore.projectGeneration.set(workbenchStore.projectGeneration.get() + 1);
  workbenchStore.previews.set([]);
  workbenchStore.files.set({});
});

function processWithOutput(output: string, exitCode: number | Promise<number>) {
  return {
    output: new ReadableStream<string>({
      start(controller) {
        controller.enqueue(output);
        controller.close();
      },
    }),
    exit: Promise.resolve(exitCode),
    kill: vi.fn(),
  };
}

describe('project command tools', () => {
  it.each([0, 1])('starts a restored project only after its install exits successfully (%i)', async (exitCode) => {
    const installExit = Promise.withResolvers<number>();
    const startedInstall = Promise.withResolvers<void>();
    spawn.mockReset();
    spawn.mockImplementationOnce(() => {
      startedInstall.resolve();
      return Promise.resolve(processWithOutput('installing dependencies\n', installExit.promise));
    });
    spawn.mockResolvedValueOnce(processWithOutput('dev server\n', 0));

    const startup = startRestoredProject(
      { type: 'Node.js', setupCommand: 'npm install', startCommand: 'npm run dev', followupMessage: '' },
      { generation: workbenchStore.projectGeneration.get(), chatId: 'command-test' },
    );

    const outcome = startup.catch((error: unknown) => error);

    await startedInstall.promise;
    expect(spawn).toHaveBeenCalledExactlyOnceWith('/bin/jsh', ['-c', 'npm install']);
    installExit.resolve(exitCode);

    if (exitCode === 0) {
      await expect(outcome).resolves.toBeUndefined();
      expect(spawn).toHaveBeenNthCalledWith(2, '/bin/jsh', ['-c', 'npm run dev']);
    } else {
      await expect(outcome).resolves.toEqual(new Error('Command exited with code 1.'));
      expect(spawn).toHaveBeenCalledOnce();
    }
  });

  it.each([0, 1])('holds batched dev and lint commands until install exits with %i', async (exitCode) => {
    vi.useFakeTimers();

    try {
      const installExit = Promise.withResolvers<number>();
      const install = processWithOutput('installing\n', installExit.promise);
      install.kill.mockImplementation(() => installExit.resolve(143));
      spawn.mockReset();
      spawn.mockResolvedValueOnce(install);

      if (exitCode === 0) {
        spawn.mockResolvedValueOnce(processWithOutput('dev dependencies available\n', 0));
        spawn.mockResolvedValueOnce(processWithOutput('lint dependencies available\n', 0));
      }

      bridge = await createProjectMcpBridge();

      const setupPromise = bridge.callTool('project_run_command', { command: 'npm install', purpose: 'install' });
      await vi.advanceTimersByTimeAsync(3_000);

      const setup = await setupPromise;
      expect(setup.structuredContent).toMatchObject({ status: 'idle' });

      const dependents = Promise.all([
        bridge.callTool('project_run_command', { command: 'npm run dev', purpose: 'run' }),
        bridge.callTool('project_run_command', { command: 'npm run lint', purpose: 'test' }),
      ]);
      await vi.advanceTimersByTimeAsync(0);
      expect(spawn).toHaveBeenCalledTimes(1);
      installExit.resolve(exitCode);
      await vi.advanceTimersByTimeAsync(10);

      for (const result of await dependents) {
        if (exitCode === 0) {
          expect(result.structuredContent).toMatchObject({ status: 'exited', exitCode: 0 });
        } else {
          expect(result.isError).toBe(true);
          expect(result.structuredContent).toMatchObject({ error: expect.stringContaining('installation failed') });
        }
      }
      expect(spawn).toHaveBeenCalledTimes(exitCode === 0 ? 3 : 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('names a missing dependency executable when a command exits with 127', async () => {
    spawn.mockResolvedValueOnce(processWithOutput('jsh: command not found: vite\n', 127));
    bridge = await createProjectMcpBridge();

    const result = await bridge.callTool('project_run_command', { command: 'npm run dev', purpose: 'run' });
    expect(result.structuredContent).toMatchObject({
      exitCode: 127,
      error: expect.stringContaining('Command not found: vite'),
    });
  });

  it('reuses the same running dev command instead of spawning another preview server', async () => {
    vi.useFakeTimers();

    try {
      let finish!: (code: number) => void;

      const process = processWithOutput(
        'server ready\n',
        new Promise<number>((resolve) => {
          finish = resolve;
        }),
      );
      process.kill.mockImplementation(() => finish(143));
      spawn.mockClear();
      spawn.mockResolvedValueOnce(process);
      bridge = await createProjectMcpBridge();

      const firstPromise = bridge.callTool('project_run_command', { command: 'npm run dev', purpose: 'run' });
      await vi.advanceTimersByTimeAsync(15_000);

      const first = await firstPromise;

      const second = await bridge.callTool('project_run_command', {
        command: 'cd /home/project && npm run dev',
        purpose: 'run',
      });
      expect(spawn).toHaveBeenCalledOnce();
      expect(second.structuredContent).toMatchObject({
        processId: (first.structuredContent as { processId: string }).processId,
        status: 'running',
        reused: true,
      });
    } finally {
      vi.useRealTimers();
    }
  });
  it('executes in the default project directory and forwards real output to Bolt Terminal', async () => {
    spawn.mockResolvedValueOnce(processWithOutput('command-marker\n', 0));
    bridge = await createProjectMcpBridge();

    const result = await bridge.callTool('project_run_command', { command: 'echo command-marker' });

    expect(spawn).toHaveBeenCalledWith('/bin/jsh', ['-c', 'echo command-marker']);
    expect(toggleTerminal).toHaveBeenCalledWith(true);
    expect(writeToBoltTerminal).toHaveBeenCalledWith('command-marker\n');
    expect(result.structuredContent).toMatchObject({
      processId: expect.stringMatching(/^p-[a-f0-9]{8}$/),
      status: 'exited',
      exitCode: 0,
      output: 'command-marker\n',
      previewReady: false,
    });
    expect(result.isError).not.toBe(true);
  });

  it('preserves WebContainer plain-object spawn errors instead of reporting success', async () => {
    spawn.mockRejectedValueOnce({ code: 'ENOENT', message: 'no such file or directory' });
    bridge = await createProjectMcpBridge();

    const result = await bridge.callTool('project_run_command', { command: 'npm install' });

    expect(result.isError).toBe(true);
    expect(result.content).toEqual([{ type: 'text', text: 'no such file or directory' }]);
    expect(writeToBoltTerminal).toHaveBeenCalledWith(
      expect.stringContaining('Command failed: no such file or directory'),
    );
  });

  it('returns failed exit status and output through both launch and output tools', async () => {
    spawn.mockResolvedValueOnce(processWithOutput('npm error missing script\n', 1));
    bridge = await createProjectMcpBridge();

    const result = await bridge.callTool('project_run_command', { command: 'npm run dev' });

    const output = await bridge.callTool('project_get_process_output', {
      processId: (result.structuredContent as Record<string, unknown>).processId,
    });

    for (const response of [result, output]) {
      expect(response.isError).toBe(true);
      expect(response.structuredContent).toMatchObject({
        status: 'exited',
        exitCode: 1,
        output: 'npm error missing script\n',
        error: 'Command exited with code 1.',
      });
    }
  });

  it('retains a long-running server and its output without pretending it finished', async () => {
    vi.useFakeTimers();

    try {
      let finish!: (code: number) => void;

      const process = processWithOutput(
        'server-listening\n',
        new Promise<number>((resolve) => {
          finish = resolve;
        }),
      );
      process.kill.mockImplementation(() => finish(143));
      spawn.mockResolvedValueOnce(process);
      bridge = await createProjectMcpBridge();

      const launchPromise = bridge.callTool('project_run_command', { command: 'npm run dev' });
      await vi.advanceTimersByTimeAsync(15_000);

      const result = await launchPromise;

      expect(result.structuredContent).toMatchObject({ status: 'timed-out', output: 'server-listening\n' });
      expect((result.structuredContent as Record<string, unknown>).exitCode).toBeUndefined();
      expect(process.kill).not.toHaveBeenCalled();
      finish(1);

      const output = await bridge.callTool('project_get_process_output', {
        processId: (result.structuredContent as Record<string, unknown>).processId,
      });
      expect(output.isError).toBe(true);
      expect(output.structuredContent).toMatchObject({ status: 'exited', exitCode: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports a live preview as tool evidence while keeping the dev server running', async () => {
    let finish!: (code: number) => void;

    const process = processWithOutput(
      'server-listening\n',
      new Promise<number>((resolve) => {
        finish = resolve;
      }),
    );
    process.kill.mockImplementation(() => finish(143));
    spawn.mockResolvedValueOnce(process);
    workbenchStore.previews.set([{ port: 5173, ready: true, baseUrl: 'https://preview.example' }]);
    bridge = await createProjectMcpBridge();

    const result = await bridge.callTool('project_run_command', { command: 'npm run dev' });

    expect(result.structuredContent).toMatchObject({
      status: 'port-ready',
      port: 5173,
      url: 'https://preview.example',
      previewReady: true,
    });
    expect(process.kill).not.toHaveBeenCalled();
  });

  it('preserves verification purpose and the exact command through output polling', async () => {
    spawn.mockResolvedValueOnce(processWithOutput('checks passed\n', 0));
    bridge = await createProjectMcpBridge();

    const launched = await bridge.callTool('project_run_command', { command: 'npm run typecheck', purpose: 'test' });

    const polled = await bridge.callTool('project_get_process_output', {
      processId: (launched.structuredContent as Record<string, unknown>).processId,
    });

    for (const result of [launched, polled]) {
      expect(result.structuredContent).toMatchObject({
        command: 'npm run typecheck',
        purpose: 'test',
        exitCode: 0,
        status: 'exited',
      });
    }
  });

  it('skips startRestoredProject when a dev server or preview is already running', async () => {
    spawn.mockReset();
    workbenchStore.previews.set([{ port: 5173, ready: true, baseUrl: 'http://localhost:5173' } as any]);

    await startRestoredProject(
      { type: 'Node.js', setupCommand: 'npm install', startCommand: 'npm run dev', followupMessage: '' },
      { generation: workbenchStore.projectGeneration.get(), chatId: 'command-test' },
    );

    expect(spawn).not.toHaveBeenCalled();
  });

  it('preserves install exitCode and output details on error without breaking the error message', async () => {
    spawn.mockReset();
    spawn.mockResolvedValueOnce(processWithOutput('line 1\nnpm ERR! could not resolve dependency\n', 1));

    const outcome = startRestoredProject(
      { type: 'Node.js', setupCommand: 'npm install', startCommand: 'npm run dev', followupMessage: '' },
      { generation: workbenchStore.projectGeneration.get(), chatId: 'command-test' },
    ).catch((error: unknown) => error);

    const err = await outcome;
    expect(err).toEqual(new Error('Command exited with code 1.'));
    expect(getRestoredProjectErrorDetails(err)).toEqual({
      stage: 'install',
      command: 'npm install',
      exitCode: 1,
      output: 'line 1\nnpm ERR! could not resolve dependency\n',
      errorText: 'Command exited with code 1.',
    });
  });

  it('reuses and skips spawning when bolt-shell already owns the shared startup guard', async () => {
    spawn.mockReset();
    bridge = await createProjectMcpBridge();

    tryBeginProjectStartup({
      source: 'bolt-shell',
      kind: 'dev',
      command: 'npm run dev',
      generation: workbenchStore.projectGeneration.get(),
    });

    const result = await bridge.callTool('project_run_command', { command: 'npm run dev', purpose: 'run' });

    expect(spawn).not.toHaveBeenCalled();
    expect(result.structuredContent).toMatchObject({ reused: true, status: 'running' });

    resetProjectStartupState(workbenchStore.projectGeneration.get());
  });

  it('returns projectStartupState to idle when the underlying dev process exits', async () => {
    vi.useFakeTimers();

    try {
      const devExit = Promise.withResolvers<number>();
      spawn.mockReset();
      spawn.mockResolvedValueOnce(processWithOutput('VITE ready\n', devExit.promise));

      bridge = await createProjectMcpBridge();

      const launchPromise = bridge.callTool('project_run_command', { command: 'npm run dev', purpose: 'run' });
      await vi.advanceTimersByTimeAsync(15_000);
      await launchPromise;

      expect(projectStartupState.get().phase).toBe('starting');

      devExit.resolve(0);
      await vi.waitFor(() => {
        expect(projectStartupState.get().phase).toBe('idle');
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('project paths', () => {
  it('directs node_modules creation to the package manager', async () => {
    bridge = await createProjectMcpBridge();

    const result = await bridge.callTool('project_create_directory', { path: 'node_modules' });
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([
      { type: 'text', text: expect.stringContaining('package manager creates node_modules') },
    ]);
  });

  it('lists the project root and accepts absolute paths inside the project', async () => {
    workbenchStore.files.set({
      '/home/project/src/App.tsx': { type: 'file', content: 'page', isBinary: false },
      '/home/project/package.json': { type: 'file', content: '{}', isBinary: false },
    });
    readFile.mockResolvedValue(new TextEncoder().encode('page'));
    bridge = await createProjectMcpBridge();

    for (const prefix of ['', '.', '/home/project', '/home/project/']) {
      const result = await bridge.callTool('project_list_paths', { path: prefix });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({ entries: [{ path: 'src/App.tsx' }, { path: 'package.json' }] });
    }

    const listing = await bridge.callTool('project_list_paths', { path: '/home/project/src' });
    expect(listing.structuredContent).toMatchObject({ entries: [{ path: 'src/App.tsx' }] });

    const read = await bridge.callTool('project_read_file', { path: '/home/project/src/App.tsx' });
    expect(read.isError).not.toBe(true);
    expect(read.structuredContent).toMatchObject({ path: 'src/App.tsx', content: 'page' });
    expect(readFile).toHaveBeenLastCalledWith('src/App.tsx');
  });

  it('rejects traversal, sibling roots, and deleting the project root', async () => {
    bridge = await createProjectMcpBridge();

    for (const outside of ['../private', '/home/project/../private', '/home/project-other/src', '/etc/passwd']) {
      const result = await bridge.callTool('project_list_paths', { path: outside });
      expect(result.isError).toBe(true);
    }

    for (const root of ['.', '/home/project']) {
      const result = await bridge.callTool('project_delete_path', { path: root, recursive: true });
      expect(result.isError).toBe(true);
    }
  });

  it('excludes generated dependency paths and points explicit listings to the project manifest', async () => {
    const file = { type: 'file', content: '{}', isBinary: false } as const;
    workbenchStore.files.set({
      '/home/project/package.json': file,
      '/home/project/package-lock.json': file,
      '/home/project/node_modules': { type: 'folder' },
      '/home/project/node_modules/.package-lock.json': file,
      '/home/project/packages/ui/node_modules/react/package.json': file,
    });
    bridge = await createProjectMcpBridge();

    const root = await bridge.callTool('project_list_paths', {});
    expect(root.structuredContent).toMatchObject({
      entries: [{ path: 'package.json' }, { path: 'package-lock.json' }],
    });

    const dependencies = await bridge.callTool('project_list_paths', { path: '/home/project/node_modules' });
    expect(dependencies.structuredContent).toMatchObject({
      entries: [],
      note: expect.stringContaining('package.json'),
    });
  });

  it('points a missing npm install lockfile read to the project lockfile', async () => {
    readFile.mockRejectedValueOnce({ code: 'ENOENT' });
    bridge = await createProjectMcpBridge();

    const result = await bridge.callTool('project_read_file', {
      path: '/home/project/node_modules/.package-lock.json',
    });
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([{ type: 'text', text: expect.stringContaining('root package-lock.json') }]);
  });
});

describe('targeted project file edits', () => {
  const original = 'const styles = {\nbutton: blue\n};\n';

  it('shares read revisions when the first two calls start concurrently', async () => {
    readFile.mockResolvedValue(new TextEncoder().encode(original));
    saveFileContent.mockClear();

    const [read] = await Promise.all([
      callProjectMcpTool('project_read_file', { path: 'src/App.tsx' }),
      callProjectMcpTool('project_list_paths', {}),
    ]);
    expect(read.structuredContent).toMatchObject({ content: original });

    const patch = await callProjectMcpTool('project_patch_file', {
      path: 'src/App.tsx',
      oldText: 'button: blue',
      newText: 'button: green',
    });
    expect(patch.structuredContent).toMatchObject({ patched: true });
    expect(saveFileContent).toHaveBeenCalledOnce();
  });

  it('rejects unknown arguments at the MCP boundary before running the operation', async () => {
    bridge = await createProjectMcpBridge();
    readFile.mockClear();

    const result = await bridge.callTool('project_read_file', { path: 'src/App.tsx', unexpected: true });

    expect(result.isError).toBe(true);
    expect(readFile).not.toHaveBeenCalled();
  });

  const prepare = async () => {
    workbenchStore.files.set({ '/home/project/src/App.tsx': { type: 'file', content: original, isBinary: false } });
    readFile.mockResolvedValue(new TextEncoder().encode(original));
    saveFileContent.mockImplementation(async (filePath: string, content: string) => {
      workbenchStore.files.set({
        ...workbenchStore.files.get(),
        [filePath]: { type: 'file', content, isBinary: false },
      });
      readFile.mockResolvedValue(new TextEncoder().encode(content));

      return true;
    });
    createFile.mockImplementation(async (filePath: string, content: string) => {
      workbenchStore.files.set({
        ...workbenchStore.files.get(),
        [filePath]: { type: 'file', content, isBinary: false },
      });
      readFile.mockResolvedValue(new TextEncoder().encode(content));

      return true;
    });
    saveFileContent.mockClear();
    createFile.mockClear();
    bridge = await createProjectMcpBridge();
  };

  it.each([true, undefined])('allows a full replacement without a reason when overwrite is %s', async (overwrite) => {
    await prepare();

    const content = 'export const App = () => <main>Replacement</main>;\n';
    const result = await bridge!.callTool('project_write_file', { path: 'src/App.tsx', content, overwrite });

    expect(result.structuredContent).toMatchObject({ written: true, created: false, changed: true });
    expect(saveFileContent).toHaveBeenCalledExactlyOnceWith('/home/project/src/App.tsx', content);
  });

  it('requires a new path when overwrite is false', async () => {
    await prepare();

    const result = await bridge!.callTool('project_write_file', {
      path: 'src/App.tsx',
      content: 'export const App = () => null;',
      overwrite: false,
    });

    expect(result.isError).toBe(true);
    expect(result.content).toEqual([{ type: 'text', text: expect.stringContaining('File already exists') }]);
    expect(saveFileContent).not.toHaveBeenCalled();
  });

  it('patches only the exact target and preserves surrounding content', async () => {
    await prepare();

    const result = await bridge!.callTool('project_patch_file', {
      path: 'src/App.tsx',
      expectedContent: original,
      oldText: 'button: blue',
      newText: 'button: green',
    });
    expect(result.structuredContent).toMatchObject({ patched: true, changed: true });
    expect(saveFileContent).toHaveBeenCalledExactlyOnceWith(
      '/home/project/src/App.tsx',
      'const styles = {\nbutton: green\n};\n',
    );
    expect(createFile).not.toHaveBeenCalled();
  });

  it('can recover a missing oldText match using a numbered read and line-range patch', async () => {
    await prepare();

    const path = 'src/App.tsx';
    const raw = await bridge!.callTool('project_read_file', { path });

    const missed = await bridge!.callTool('project_patch_file', {
      path,
      oldText: '  button: blue',
      newText: '  button: green',
    });
    expect(missed.isError).toBe(true);
    expect(missed.content).toEqual([{ type: 'text', text: expect.stringContaining('then use project_replace_lines') }]);
    expect(saveFileContent).not.toHaveBeenCalled();

    const numbered = await bridge!.callTool('project_read_file', { path, numbered: true });
    const revision = (raw.structuredContent as { revision: string }).revision;
    expect(numbered.structuredContent).toMatchObject({
      lineCount: 3,
      content: '1: const styles = {\n2: button: blue\n3: };',
      revision,
    });

    const patch = await bridge!.callTool('project_replace_lines', {
      path,
      startLine: 2,
      endLine: 2,
      expectedRevision: revision,
      newText: '  button: green,\n  link: blue,',
    });
    expect(patch.structuredContent).toMatchObject({ patched: true, changed: true });
    expect(saveFileContent).toHaveBeenCalledExactlyOnceWith(
      '/home/project/src/App.tsx',
      'const styles = {\n  button: green,\n  link: blue,\n};\n',
    );
  });

  it('preserves CRLF when the supplied text uses LF line endings', async () => {
    await prepare();

    const path = 'src/App.tsx';
    readFile.mockResolvedValue(new TextEncoder().encode('// header\r\nconst styles = {\r\nbutton: blue\r\n};\r\n'));
    await bridge!.callTool('project_read_file', { path });

    const patch = await bridge!.callTool('project_patch_file', {
      path,
      oldText: '\nbutton: blue\n',
      newText: '\nbutton: green\n',
    });
    expect(patch.structuredContent).toMatchObject({ patched: true, changed: true });
    expect(saveFileContent).toHaveBeenCalledExactlyOnceWith(
      '/home/project/src/App.tsx',
      '// header\r\nconst styles = {\r\nbutton: green\r\n};\r\n',
    );
  });

  it('rejects duplicate matches that differ only in line endings', async () => {
    await prepare();

    const path = 'src/App.tsx';
    readFile.mockResolvedValue(new TextEncoder().encode('same\ntext\n\nsame\r\ntext'));
    await bridge!.callTool('project_read_file', { path });

    const patch = await bridge!.callTool('project_patch_file', { path, oldText: 'same\ntext', newText: 'updated' });

    expect(patch.isError).toBe(true);
    expect(patch.content).toEqual([{ type: 'text', text: expect.stringContaining('ambiguous') }]);
    expect(saveFileContent).not.toHaveBeenCalled();
  });

  it('rejects unguarded, invalid, and stale line ranges', async () => {
    await prepare();

    const path = 'src/App.tsx';
    const read = await bridge!.callTool('project_read_file', { path, numbered: true });
    const expectedRevision = (read.structuredContent as { revision: string }).revision;
    const edit = { path, lineRange: { start: 2, end: 2 }, newText: 'button: green' };

    const unguarded = await bridge!.callTool('project_patch_file', edit);
    expect(unguarded.isError).toBe(true);
    expect(unguarded.content).toEqual([{ type: 'text', text: expect.stringContaining('Copy the revision') }]);

    const invalidRange = await bridge!.callTool('project_patch_file', {
      ...edit,
      expectedRevision,
      lineRange: { start: 2, end: 4 },
    });
    expect(invalidRange.isError).toBe(true);
    expect(invalidRange.content).toEqual([
      { type: 'text', text: expect.stringContaining('requested lines 2 through 4, but the file has 3 numbered lines') },
    ]);

    readFile.mockResolvedValue(new TextEncoder().encode(`// edited elsewhere\n${original}`));

    const stale = await bridge!.callTool('project_patch_file', { ...edit, expectedRevision });
    expect(stale.isError).toBe(true);
    expect(stale.content).toEqual([{ type: 'text', text: expect.stringContaining('file changed') }]);

    const staleNumbered = await bridge!.callTool('project_replace_lines', {
      path,
      startLine: 2,
      endLine: 2,
      expectedRevision,
      newText: edit.newText,
    });
    expect(staleNumbered.isError).toBe(true);
    expect(saveFileContent).not.toHaveBeenCalled();
  });

  it('refuses stale or ambiguous patches', async () => {
    await prepare();

    const stale = await bridge!.callTool('project_patch_file', {
      path: 'src/App.tsx',
      expectedContent: 'stale',
      oldText: 'button: blue',
      newText: 'button: green',
    });
    expect(stale.isError).toBe(true);
    readFile.mockResolvedValueOnce(new TextEncoder().encode('same same'));

    const ambiguous = await bridge!.callTool('project_patch_file', {
      path: 'src/App.tsx',
      expectedContent: 'same same',
      oldText: 'same',
      newText: 'other',
    });
    expect(ambiguous.isError).toBe(true);
    expect(saveFileContent).not.toHaveBeenCalled();
  });

  it('permits justified full replacements and reports no-op writes accurately', async () => {
    await prepare();

    const unchanged = await bridge!.callTool('project_write_file', { path: 'src/App.tsx', content: original });
    expect(unchanged.structuredContent).toMatchObject({ changed: false });
    expect(saveFileContent).not.toHaveBeenCalled();

    const replaced = await bridge!.callTool('project_write_file', {
      path: 'src/App.tsx',
      content: 'export const layout = "new";\n',
      replacementReason: 'The user requested replacing this entire starter page.',
    });
    expect(replaced.structuredContent).toMatchObject({ written: true, created: false, changed: true });
    expect(saveFileContent).toHaveBeenCalledExactlyOnceWith(
      '/home/project/src/App.tsx',
      'export const layout = "new";\n',
    );
  });

  it('patches with a read revision without reproducing the entire expected file', async () => {
    await prepare();

    const read = await bridge!.callTool('project_read_file', { path: 'src/App.tsx' });
    const revision = (read.structuredContent as { revision: string }).revision;
    expect(revision).toMatch(/^[a-f0-9]{64}$/);

    const result = await bridge!.callTool('project_patch_file', {
      path: 'src/App.tsx',
      expectedRevision: revision,
      oldText: 'button: blue',
      newText: 'button: green',
    });
    expect(result.isError).not.toBe(true);
    expect(saveFileContent).toHaveBeenCalledExactlyOnceWith(
      '/home/project/src/App.tsx',
      'const styles = {\nbutton: green\n};\n',
    );
  });

  it('uses the latest read revision when a patch omits expectedRevision', async () => {
    await prepare();

    await bridge!.callTool('project_read_file', { path: 'src/App.tsx' });

    const result = await bridge!.callTool('project_patch_file', {
      path: 'src/App.tsx',
      oldText: 'button: blue',
      newText: 'button: green',
    });

    expect(result.isError).not.toBe(true);
    expect(saveFileContent).toHaveBeenCalledExactlyOnceWith(
      '/home/project/src/App.tsx',
      'const styles = {\nbutton: green\n};\n',
    );
  });

  it('rejects a stale revision and a patch without any concurrency check', async () => {
    await prepare();

    const read = await bridge!.callTool('project_read_file', { path: 'src/App.tsx' });
    readFile.mockResolvedValue(new TextEncoder().encode(`${original}// user edit\n`));

    const stale = await bridge!.callTool('project_patch_file', {
      path: 'src/App.tsx',
      expectedRevision: (read.structuredContent as { revision: string }).revision,
      oldText: 'button: blue',
      newText: 'button: green',
    });
    expect(stale.isError).toBe(true);
    expect(stale.content).toEqual([{ type: 'text', text: expect.stringContaining('Read the file again') }]);

    const unchecked = await bridge!.callTool('project_patch_file', {
      path: 'src/App.tsx',
      oldText: 'button: blue',
      newText: 'button: green',
    });
    expect(unchecked.isError).toBe(true);
    expect(saveFileContent).not.toHaveBeenCalled();
  });

  it('saves JS/TS source with syntax errors as a warning and still rejects invalid package.json', async () => {
    await prepare();

    const badPatch = await bridge!.callTool('project_patch_file', {
      path: 'src/App.tsx',
      expectedContent: original,
      oldText: 'button: blue',
      newText: 'button: <',
    });
    expect(badPatch.isError).not.toBe(true);
    expect(badPatch.structuredContent).toMatchObject({
      patched: true,
      changed: true,
      validationWarning: expect.stringContaining('Syntax warning'),
    });

    const badPkg = await bridge!.callTool('project_write_file', {
      path: 'package.json',
      content: '{"name": "broken",}',
    });
    expect(badPkg.isError).toBe(true);
    expect(badPkg.content).toEqual([{ type: 'text', text: expect.stringContaining('File was not saved') }]);
    expect(createFile).not.toHaveBeenCalled();
  });

  it('saves malformed new JS/TS files with a validation warning while accepting tsconfig.json with comments', async () => {
    await prepare();
    readFile.mockRejectedValueOnce({ code: 'ENOENT' });

    const brokenTsx = await bridge!.callTool('project_write_file', {
      path: 'src/Broken.tsx',
      content: 'export const Broken = () => <main>',
      overwrite: false,
    });
    expect(brokenTsx.isError).not.toBe(true);
    expect(brokenTsx.structuredContent).toMatchObject({
      created: true,
      written: true,
      validationWarning: expect.stringContaining('Syntax warning'),
    });
    expect(createFile).toHaveBeenCalledWith('/home/project/src/Broken.tsx', 'export const Broken = () => <main>');

    readFile.mockRejectedValueOnce({ code: 'ENOENT' });

    const tsconfigContent = '{\n  // JSONC tsconfig\n  "compilerOptions": { "strict": true, }\n}\n';

    const tsconfigResult = await bridge!.callTool('project_write_file', {
      path: 'tsconfig.json',
      content: tsconfigContent,
    });
    expect(tsconfigResult.isError).not.toBe(true);
    expect(tsconfigResult.structuredContent).not.toHaveProperty('validationWarning');
    expect(createFile).toHaveBeenCalledWith('/home/project/tsconfig.json', tsconfigContent);
  });

  it('confirms writes by reading back from WebContainer FS and errors on mismatch', async () => {
    await prepare();

    const content = 'export const Verified = true;\n';
    readFile.mockRejectedValueOnce({ code: 'ENOENT' });
    readFile.mockResolvedValueOnce(new TextEncoder().encode('CORRUPTED_ON_DISK'));

    const mismatch = await bridge!.callTool('project_write_file', {
      path: 'src/Verified.ts',
      content,
    });
    expect(mismatch.isError).toBe(true);
    expect(mismatch.content).toEqual([{ type: 'text', text: expect.stringMatching(/mismatch|verification/i) }]);
  });

  it('treats files created by shell inside the watcher buffer as existing and ends with FilesStore tracking them', async () => {
    await prepare();

    // Simulate shell writing disk file before FilesStore watcher flushes it into workbenchStore.files
    const shellContent = 'export const fromShell = 1;\n';
    const nextContent = 'export const fromShell = 2;\n';
    readFile.mockResolvedValueOnce(new TextEncoder().encode(shellContent));

    const blockedNoOverwrite = await bridge!.callTool('project_write_file', {
      path: 'src/generated.ts',
      content: nextContent,
      overwrite: false,
    });
    expect(blockedNoOverwrite.isError).toBe(true);
    expect(blockedNoOverwrite.content).toEqual([
      { type: 'text', text: expect.stringContaining('File already exists') },
    ]);

    readFile.mockResolvedValueOnce(new TextEncoder().encode(shellContent));

    const result = await bridge!.callTool('project_write_file', {
      path: 'src/generated.ts',
      content: nextContent,
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ written: true, created: false, changed: true });
    expect(workbenchStore.files.get()['/home/project/src/generated.ts']).toMatchObject({
      type: 'file',
      content: nextContent,
    });
  });

  it('directs patches for a missing file back to a full write', async () => {
    await prepare();
    readFile.mockRejectedValueOnce({ code: 'ENOENT' });

    const result = await bridge!.callTool('project_patch_file', {
      path: 'src/PomodoroTimer.tsx',
      expectedRevision: 'a'.repeat(64),
      lineRange: { start: 1, end: 1 },
      newText: 'export const Timer = () => null;',
    });

    expect(result.isError).toBe(true);
    expect(result.content).toEqual([
      { type: 'text', text: expect.stringContaining('Create it with project_write_file') },
    ]);
    expect(saveFileContent).not.toHaveBeenCalled();
  });

  it('saves the corrected JSX source in a generated file and reports the repair', async () => {
    await prepare();
    readFile.mockRejectedValueOnce({ code: 'ENOENT' });

    const path = 'src/PomodoroTimer.tsx';

    const content =
      "export const Timer = () => (\n  <ul>\n    {['Work'] as const}.map((label) => <li key={label}>{label}</li>)}\n  </ul>\n);\n";

    const result = await bridge!.callTool('project_write_file', { path, content });

    expect(result.structuredContent).toMatchObject({
      created: true,
      changed: true,
      sourceRepair: expect.stringContaining('.map()'),
    });
    expect(createFile).toHaveBeenCalledExactlyOnceWith(
      '/home/project/src/PomodoroTimer.tsx',
      content.replace("{['Work'] as const}", "{(['Work'] as const)"),
    );
  });
});
