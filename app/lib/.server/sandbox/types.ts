export type SandboxProviderId = 'webcontainer' | 'e2b' | 'daytona';

export type SandboxStatus = 'creating' | 'running' | 'paused' | 'stopped' | 'destroyed' | 'error';

export interface SandboxCreateOptions {
  projectId: string;
  userId: string;
  template?: string;
  cpuCount?: number;
  memoryMb?: number;
  idleTimeoutMs?: number;
  publicPreview?: boolean;
  envVars?: Record<string, string>;
}

export interface SandboxDescriptor {
  sandboxId: string;
  provider: SandboxProviderId;
  projectId: string;
  userId: string;
  status: SandboxStatus;
  createdAt: string;
  lastActiveAt: string;
  executionTarget: 'browser-webcontainer' | 'remote-vm';
}

export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
}

export interface TerminalStreamHandle {
  processId: string;
  output: ReadableStream<Uint8Array>;
  close: () => Promise<void>;
}

export interface SandboxFileEntry {
  path: string;
  type: 'file' | 'directory';
  sizeBytes?: number;
}

export interface PreviewEndpoint {
  port: number;
  url: string;
  expiresAt?: string;
  browserAccessible: boolean;
}

export interface SandboxProviderCapabilities {
  remoteExecution: boolean;
  persistentPause: boolean;
  signedPreviewUrls: boolean;
  browserHosted: boolean;
}

export interface SandboxProvider {
  readonly providerId: SandboxProviderId;
  readonly capabilities: SandboxProviderCapabilities;

  // Lifecycle
  createSandbox(options: SandboxCreateOptions): Promise<SandboxDescriptor>;
  getSandbox(sandboxId: string): Promise<SandboxDescriptor | null>;
  startSandbox(sandboxId: string): Promise<SandboxDescriptor>;
  stopSandbox(sandboxId: string): Promise<void>;
  restartSandbox(sandboxId: string): Promise<SandboxDescriptor>;
  destroySandbox(sandboxId: string): Promise<void>;

  // Commands & Terminal Output
  executeCommand(
    sandboxId: string,
    command: string,
    options?: { cwd?: string; timeoutMs?: number; env?: Record<string, string> },
  ): Promise<CommandResult>;
  streamTerminalOutput(
    sandboxId: string,
    command: string,
    options?: { cwd?: string; env?: Record<string, string> },
  ): Promise<TerminalStreamHandle>;

  // Filesystem (Binary-Safe)
  readFile(sandboxId: string, filePath: string): Promise<Uint8Array>;
  writeFile(sandboxId: string, filePath: string, content: Uint8Array | string): Promise<void>;
  writeFiles(sandboxId: string, files: Array<{ path: string; content: Uint8Array | string }>): Promise<void>;
  deleteFile(sandboxId: string, filePath: string): Promise<void>;
  listFiles(
    sandboxId: string,
    dirPath?: string,
    options?: { recursive?: boolean; ignore?: string[] },
  ): Promise<SandboxFileEntry[]>;

  // Preview & File Retrieval / Restoration
  exposePort(
    sandboxId: string,
    port: number,
    options?: { public?: boolean; ttlSeconds?: number },
  ): Promise<PreviewEndpoint>;
  getPreviewUrl(sandboxId: string, port: number): Promise<PreviewEndpoint | null>;
  createSnapshot(
    sandboxId: string,
    options?: { includeNodeModules?: boolean },
  ): Promise<{ snapshotId?: string; archiveBytes?: Uint8Array }>;
  restoreSnapshot(
    sandboxId: string,
    source: { snapshotId?: string; archiveBytes?: Uint8Array },
  ): Promise<void>;
}
