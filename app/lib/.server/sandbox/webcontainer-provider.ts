import { ApiError } from '~/lib/.server/api/errors';
import type {
  CommandResult,
  PreviewEndpoint,
  SandboxCreateOptions,
  SandboxDescriptor,
  SandboxFileEntry,
  SandboxProvider,
  TerminalStreamHandle,
} from './types';

/**
 * Browser-hosted WebContainer compatibility descriptor.
 *
 * WebContainers (`@webcontainer/api`) run inside the user's browser WASM worker,
 * not inside the server runtime. Server routes use this adapter to resolve
 * browser preview metadata consistently while rejecting server-side remote execution
 * calls until an approved remote provider (`e2b` or `daytona`) is enabled.
 */
export class WebContainerCompatSandboxProvider implements SandboxProvider {
  readonly providerId = 'webcontainer' as const;
  readonly capabilities = {
    remoteExecution: false,
    persistentPause: false,
    signedPreviewUrls: false,
    browserHosted: true,
  } as const;

  #sessions = new Map<string, SandboxDescriptor>();

  async createSandbox(options: SandboxCreateOptions): Promise<SandboxDescriptor> {
    const now = new Date().toISOString();
    const descriptor: SandboxDescriptor = {
      sandboxId: `wc_${options.projectId}`,
      provider: 'webcontainer',
      projectId: options.projectId,
      userId: options.userId,
      status: 'running',
      createdAt: now,
      lastActiveAt: now,
      executionTarget: 'browser-webcontainer',
    };
    this.#sessions.set(descriptor.sandboxId, descriptor);
    return descriptor;
  }

  async getSandbox(sandboxId: string): Promise<SandboxDescriptor | null> {
    return this.#sessions.get(sandboxId) ?? null;
  }

  async startSandbox(sandboxId: string): Promise<SandboxDescriptor> {
    const existing = this.#sessions.get(sandboxId);
    if (!existing) {
      throw new ApiError('Browser WebContainer session not registered.', { status: 404, code: 'sandbox_not_found' });
    }
    const updated: SandboxDescriptor = {
      ...existing,
      status: 'running',
      lastActiveAt: new Date().toISOString(),
    };
    this.#sessions.set(sandboxId, updated);
    return updated;
  }

  async stopSandbox(sandboxId: string): Promise<void> {
    const existing = this.#sessions.get(sandboxId);
    if (existing) {
      this.#sessions.set(sandboxId, { ...existing, status: 'stopped', lastActiveAt: new Date().toISOString() });
    }
  }

  async restartSandbox(sandboxId: string): Promise<SandboxDescriptor> {
    return this.startSandbox(sandboxId);
  }

  async destroySandbox(sandboxId: string): Promise<void> {
    this.#sessions.delete(sandboxId);
  }

  async executeCommand(): Promise<CommandResult> {
    throw new ApiError(
      'WebContainer commands execute inside the browser runtime. Select a server remote sandbox provider (E2B or Daytona) for remote execution.',
      { status: 501, code: 'remote_sandbox_not_configured', isRetryable: false },
    );
  }

  async streamTerminalOutput(): Promise<TerminalStreamHandle> {
    throw new ApiError('Server terminal streaming requires an approved remote sandbox provider (E2B or Daytona).', {
      status: 501,
      code: 'remote_sandbox_not_configured',
      isRetryable: false,
    });
  }

  async readFile(): Promise<Uint8Array> {
    throw new ApiError('Remote sandbox file read is unavailable for browser WebContainer sessions.', {
      status: 501,
      code: 'remote_sandbox_not_configured',
      isRetryable: false,
    });
  }

  async writeFile(): Promise<void> {
    throw new ApiError('Remote sandbox file write is unavailable for browser WebContainer sessions.', {
      status: 501,
      code: 'remote_sandbox_not_configured',
      isRetryable: false,
    });
  }

  async writeFiles(): Promise<void> {
    throw new ApiError('Remote sandbox batch write is unavailable for browser WebContainer sessions.', {
      status: 501,
      code: 'remote_sandbox_not_configured',
      isRetryable: false,
    });
  }

  async deleteFile(): Promise<void> {
    throw new ApiError('Remote sandbox file delete is unavailable for browser WebContainer sessions.', {
      status: 501,
      code: 'remote_sandbox_not_configured',
      isRetryable: false,
    });
  }

  async listFiles(): Promise<SandboxFileEntry[]> {
    throw new ApiError('Remote sandbox listing is unavailable for browser WebContainer sessions.', {
      status: 501,
      code: 'remote_sandbox_not_configured',
      isRetryable: false,
    });
  }

  async exposePort(sandboxId: string, port: number): Promise<PreviewEndpoint> {
    const cleanId = sandboxId.replace(/^wc_/, '');
    return {
      port,
      url: `https://${cleanId}.local-credentialless.webcontainer-api.io`,
      browserAccessible: true,
    };
  }

  async getPreviewUrl(sandboxId: string, port: number): Promise<PreviewEndpoint | null> {
    return this.exposePort(sandboxId, port);
  }

  async createSnapshot(): Promise<{ snapshotId?: string; archiveBytes?: Uint8Array }> {
    throw new ApiError(
      'WebContainer snapshots are exported in the browser via snapshotZip and uploaded via /api/projects/sync.',
      { status: 501, code: 'remote_sandbox_not_configured', isRetryable: false },
    );
  }

  async restoreSnapshot(): Promise<void> {
    throw new ApiError(
      'WebContainer snapshots are restored in the browser from /api/projects/:id.',
      { status: 501, code: 'remote_sandbox_not_configured', isRetryable: false },
    );
  }
}
