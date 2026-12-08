import { atom } from 'nanostores';

export interface ClientCreditAccount {
  id: string;
  userId: string;
  balance: number;
  reservedBalance: number;
  lifetimeGranted: number;
  lifetimeSpent: number;
  lastRefillAt: string | null;
  updatedAt: string;
}

export interface ClientCreditTransaction {
  id: string;
  amount: number;
  balanceAfter: number;
  transactionType: string;
  description: string | null;
  createdAt: string;
}

export interface ClientCreditUsageLog {
  id: string;
  endpoint: string;
  provider: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  creditsCharged: number;
  durationMs: number | null;
  statusCode: number;
  createdAt: string;
}

export type PlanTier = 'free' | 'pro' | 'enterprise';
export type UpgradeModalReason = 'insufficient_credits' | 'tier_3_locked' | 'upgrade_prompt';

export interface CreditsStoreState {
  configured: boolean;
  planTier: PlanTier;
  loading: boolean;
  loaded: boolean;
  account: ClientCreditAccount | null;
  transactions: ClientCreditTransaction[];
  usageLogs: ClientCreditUsageLog[];
  error: string | null;
  upgradeModalOpen: boolean;
  upgradeModalReason: UpgradeModalReason | null;
}

export const creditsStore = atom<CreditsStoreState>({
  configured: false,
  planTier: 'free',
  loading: false,
  loaded: false,
  account: null,
  transactions: [],
  usageLogs: [],
  error: null,
  upgradeModalOpen: false,
  upgradeModalReason: null,
});

export function isCreditsExhausted(state: CreditsStoreState): boolean {
  return Boolean(state.configured && state.loaded && state.account && state.account.balance <= 0);
}

export function openUpgradeModal(reason: UpgradeModalReason = 'upgrade_prompt'): void {
  creditsStore.set({
    ...creditsStore.get(),
    upgradeModalOpen: true,
    upgradeModalReason: reason,
  });
}

export function closeUpgradeModal(): void {
  creditsStore.set({
    ...creditsStore.get(),
    upgradeModalOpen: false,
    upgradeModalReason: null,
  });
}

export async function fetchCreditsSummary(): Promise<void> {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') {
    return;
  }

  creditsStore.set({
    ...creditsStore.get(),
    loading: true,
    error: null,
  });

  try {
    const response = await fetch('/api/credits', {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });

    if (!response.ok) {
      creditsStore.set({
        ...creditsStore.get(),
        loading: false,
        loaded: true,
        error: `Unable to load credit balance (${response.status}).`,
      });
      return;
    }

    const data = (await response.json()) as {
      configured?: boolean;
      planTier?: PlanTier;
      account?: ClientCreditAccount | null;
      transactions?: ClientCreditTransaction[];
      usageLogs?: ClientCreditUsageLog[];
    };

    const prior = creditsStore.get();
    creditsStore.set({
      configured: Boolean(data.configured),
      planTier: data.planTier === 'pro' || data.planTier === 'enterprise' ? data.planTier : 'free',
      loading: false,
      loaded: true,
      account: data.account ?? null,
      transactions: Array.isArray(data.transactions) ? data.transactions : [],
      usageLogs: Array.isArray(data.usageLogs) ? data.usageLogs : [],
      error: null,
      upgradeModalOpen: prior.upgradeModalOpen,
      upgradeModalReason: prior.upgradeModalReason,
    });
  } catch {
    creditsStore.set({
      ...creditsStore.get(),
      loading: false,
      loaded: true,
      error: 'Unable to load credit balance.',
    });
  }
}

export function applyLiveUsageUpdate(update: {
  remainingBalance?: number;
  creditsCharged?: number;
}): void {
  const current = creditsStore.get();
  if (!current.account) {
    return;
  }

  const nextAccount: ClientCreditAccount = {
    ...current.account,
    balance:
      typeof update.remainingBalance === 'number' && Number.isFinite(update.remainingBalance)
        ? update.remainingBalance
        : current.account.balance,
    lifetimeSpent:
      typeof update.creditsCharged === 'number' && Number.isFinite(update.creditsCharged)
        ? Number((current.account.lifetimeSpent + update.creditsCharged).toFixed(4))
        : current.account.lifetimeSpent,
  };

  creditsStore.set({
    ...current,
    account: nextAccount,
  });
}
