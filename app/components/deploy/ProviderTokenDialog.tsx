import * as Dialog from '@radix-ui/react-dialog';
import React, { useState } from 'react';
import { toast } from 'react-toastify';
import { updateNetlifyConnection } from '~/lib/stores/netlify';
import { updateVercelConnection } from '~/lib/stores/vercel';

interface ProviderTokenDialogProps {
  provider: 'vercel' | 'netlify' | null;
  onClose: () => void;
  onConnected: (provider: 'vercel' | 'netlify') => void | Promise<void>;
}

const PROVIDER_META = {
  vercel: {
    name: 'Vercel',
    endpoint: '/api/vercel-user',
    tokenUrl: 'https://vercel.com/account/tokens',
    placeholder: 'Enter your Vercel personal access token',
  },
  netlify: {
    name: 'Netlify',
    endpoint: '/api/netlify-user',
    tokenUrl: 'https://app.netlify.com/user/applications#personal-access-tokens',
    placeholder: 'Enter your Netlify personal access token',
  },
} as const;

export function ProviderTokenDialog({ provider, onClose, onConnected }: ProviderTokenDialogProps) {
  const [token, setToken] = useState('');
  const [isConnecting, setIsConnecting] = useState(false);

  if (!provider) {
    return null;
  }

  const meta = PROVIDER_META[provider];

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();

    const trimmedToken = token.trim();

    if (!trimmedToken) {
      return;
    }

    setIsConnecting(true);

    try {
      const response = await fetch(meta.endpoint, {
        headers: {
          Authorization: `Bearer ${trimmedToken}`,
        },
        credentials: 'same-origin',
      });

      if (!response.ok) {
        const errData = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || `Failed to verify ${meta.name} token`);
      }

      const userData = (await response.json()) as Record<string, unknown>;

      if (provider === 'vercel') {
        updateVercelConnection({
          user: userData as never,
          token: trimmedToken,
        });
      } else {
        updateNetlifyConnection({
          user: userData as never,
          token: trimmedToken,
        });
      }

      toast.success(`Connected to ${meta.name}`);
      setToken('');
      onClose();
      await onConnected(provider);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : `Failed to connect to ${meta.name}`);
    } finally {
      setIsConnecting(false);
    }
  };

  return (
    <Dialog.Root open={Boolean(provider)} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/50 z-[260]" />
        <Dialog.Content className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-[261] w-full max-w-md rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 p-6 shadow-xl">
          <div className="flex items-center justify-between mb-4">
            <Dialog.Title className="text-lg font-semibold text-bolt-elements-textPrimary">
              Connect to {meta.name}
            </Dialog.Title>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="Close"
                className="p-1 rounded-md text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary"
              >
                <div className="i-ph:x w-4 h-4" />
              </button>
            </Dialog.Close>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-sm text-bolt-elements-textSecondary mb-2" htmlFor="provider-pat-input">
                Personal Access Token
              </label>
              <input
                id="provider-pat-input"
                type="password"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                disabled={isConnecting}
                placeholder={meta.placeholder}
                className="w-full px-3 py-2 rounded-lg text-sm bg-bolt-elements-background-depth-2 border border-bolt-elements-borderColor text-bolt-elements-textPrimary placeholder:text-bolt-elements-textTertiary focus:outline-none focus:ring-2 focus:ring-bolt-elements-focus"
              />
              <a
                href={meta.tokenUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-2 inline-flex items-center gap-1 text-xs text-bolt-elements-textSecondary hover:underline"
              >
                Get your {meta.name} token
                <div className="i-ph:arrow-square-out w-3.5 h-3.5" />
              </a>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-lg text-sm text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isConnecting || !token.trim()}
                className="px-4 py-2 rounded-lg text-sm font-medium bg-[var(--orix-accent)] hover:bg-[var(--orix-accent-hover)] text-[var(--orix-on-accent)] disabled:opacity-50"
              >
                {isConnecting ? 'Connecting...' : `Connect & Deploy`}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
