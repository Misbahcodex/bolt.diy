import { useStore } from '@nanostores/react';
import React from 'react';
import { Link } from 'react-router';
import { Dialog, DialogButton, DialogDescription, DialogRoot, DialogTitle } from '~/components/ui/Dialog';
import { closeUpgradeModal, creditsStore } from '~/lib/stores/credits';

export const UpgradeModal: React.FC = () => {
  const state = useStore(creditsStore);

  if (!state.upgradeModalOpen) {
    return null;
  }

  const isTier3Locked = state.upgradeModalReason === 'tier_3_locked';
  const isOutOfCredits = state.upgradeModalReason === 'insufficient_credits' || (state.account?.balance ?? 1) <= 0;

  const title = isTier3Locked
    ? 'Tier 3 Deep Reasoning Requires Pro'
    : isOutOfCredits
      ? '0 Credits Remaining'
      : 'Upgrade to ORIX Studio Pro';

  const description = isTier3Locked
    ? 'Tier 3 architectural and deep-reasoning models are locked on the Free plan. Upgrade to Pro to unlock Tier 3 routing.'
    : isOutOfCredits
      ? 'Your available AI credit balance has reached 0. Prompt input is locked until your balance is refilled or upgraded.'
      : 'Unlock higher monthly credits, Tier 3 Deep Reasoning models, and faster rate limits with ORIX Studio Pro.';

  return (
    <DialogRoot open={state.upgradeModalOpen}>
      <Dialog
        onClose={closeUpgradeModal}
        className="p-6 max-w-md rounded-2xl bg-[var(--orix-bg-surface)] border border-[var(--orix-border)] shadow-xl"
      >
        <div className="flex items-center gap-2.5 mb-2">
          <div className="w-8 h-8 rounded-lg bg-[#345B63]/20 border border-[#7DB7B0]/30 flex items-center justify-center text-[#7DB7B0]">
            <div className={isTier3Locked ? 'i-ph:lock-key text-lg' : 'i-ph:coins text-lg'} />
          </div>
          <DialogTitle className="text-base font-semibold text-[var(--orix-text-primary)]">{title}</DialogTitle>
        </div>

        <DialogDescription className="text-xs text-[var(--orix-text-secondary)] leading-relaxed">
          {description}
        </DialogDescription>

        <div className="mt-4 rounded-xl border border-[var(--orix-border)] bg-[var(--orix-bg-subsurface)] p-3.5 text-xs space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[var(--orix-text-secondary)]">Current Plan</span>
            <span className="font-semibold capitalize text-[var(--orix-text-primary)]">{state.planTier}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[var(--orix-text-secondary)]">Available Balance</span>
            <span className="font-mono font-semibold text-[var(--orix-text-primary)]">
              {(state.account?.balance ?? 0).toFixed(2)} credits
            </span>
          </div>
        </div>

        <div className="mt-3 rounded-xl border border-[#345B63]/40 bg-[#152D35]/40 p-3.5 text-xs space-y-1.5">
          <div className="flex items-center justify-between font-semibold text-[#F8FFFE]">
            <span>ORIX Studio Pro (Target Plan)</span>
            <span className="font-mono text-[#D4ECDD]">$10/mo</span>
          </div>
          <ul className="space-y-1 text-[#A9BBC2] text-[11px] list-disc pl-4">
            <li>500 credits / month + top-up packs (250/$5, 600/$10)</li>
            <li>Tier 1, Tier 2 &amp; Tier 3 Deep Reasoning Auto-Pilot routing</li>
            <li>Higher rate limits (10 req/min · 120 req/hr)</li>
          </ul>
          <p className="text-[11px] text-[#7DB7B0] pt-1">
            Commercial checkout launches once the payment provider is finalized.
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 mt-5">
          <DialogButton type="secondary" onClick={closeUpgradeModal}>
            Close
          </DialogButton>
          <Link
            to="/#pricing"
            onClick={closeUpgradeModal}
            className="inline-flex items-center justify-center rounded-lg border border-[var(--orix-border)] px-3 py-1.5 text-xs font-medium text-[var(--orix-text-primary)] hover:bg-[var(--orix-bg-subsurface)] transition-colors"
          >
            View Plans
          </Link>
          <Link
            to="/account"
            onClick={closeUpgradeModal}
            className="inline-flex items-center justify-center rounded-lg bg-[#345B63] px-3.5 py-1.5 text-xs font-semibold text-[#F8FFFE] hover:bg-[#29494f] transition-colors"
          >
            Account &amp; Credits
          </Link>
        </div>
      </Dialog>
    </DialogRoot>
  );
};
