import { RouterContextProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getConfiguredSandboxProviderId,
  getSandboxProviderStatus,
  resolveSandboxProvider,
  WebContainerCompatSandboxProvider,
} from './index';

describe('ORIX SandboxProvider abstraction (S1-11 / S1-14)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('defaults to browser-hosted WebContainer compat adapter and reports pending remote provider decision', async () => {
    const provider = resolveSandboxProvider();
    expect(provider.providerId).toBe('webcontainer');
    expect(provider.capabilities.browserHosted).toBe(true);
    expect(provider.capabilities.remoteExecution).toBe(false);

    const status = getSandboxProviderStatus();
    expect(status.activeProvider).toBe('webcontainer');
    expect(status.remoteSandboxReady).toBe(false);
    expect(status.pendingDecision).toBe(true);

    const descriptor = await provider.createSandbox({ projectId: 'proj_1', userId: 'usr_1' });
    expect(descriptor.sandboxId).toBe('wc_proj_1');
    expect(descriptor.status).toBe('running');

    const preview = await provider.exposePort(descriptor.sandboxId, 5173);
    expect(preview.url).toBe('https://proj_1.local-credentialless.webcontainer-api.io');

    await expect(provider.executeCommand(descriptor.sandboxId, 'pnpm test')).rejects.toMatchObject({
      status: 501,
      code: 'remote_sandbox_not_configured',
    });

    await provider.stopSandbox(descriptor.sandboxId);
    expect((await provider.getSandbox(descriptor.sandboxId))?.status).toBe('stopped');
    await provider.destroySandbox(descriptor.sandboxId);
    expect(await provider.getSandbox(descriptor.sandboxId)).toBeNull();
  });

  it('fails closed cleanly when ORIX_SANDBOX_PROVIDER requests an unimplemented remote provider', () => {
    const e2bContext = Object.assign(new RouterContextProvider(), {
      cloudflare: { env: { ORIX_SANDBOX_PROVIDER: 'e2b' } },
    });

    expect(getConfiguredSandboxProviderId(e2bContext)).toBe('e2b');
    expect(getSandboxProviderStatus(e2bContext)).toMatchObject({
      activeProvider: 'e2b',
      remoteSandboxReady: false,
      pendingDecision: true,
    });
    expect(() => resolveSandboxProvider(e2bContext)).toThrow(/not implemented|credentials/i);
    expect(new WebContainerCompatSandboxProvider().providerId).toBe('webcontainer');
  });
});
