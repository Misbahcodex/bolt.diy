import React from 'react';
import { classNames } from '~/utils/classNames';

interface DiscussModeNoticeProps {
  onSwitchToAgent: () => void;
  className?: string;
}

export function DiscussModeNotice({ onSwitchToAgent, className }: DiscussModeNoticeProps) {
  return (
    <div
      role="status"
      data-testid="discuss-mode-notice"
      className={classNames(
        'mb-2 w-full flex items-center justify-between gap-3 px-3.5 py-2 rounded-[var(--orix-radius-panel)] border border-[var(--orix-info)]/30 bg-[var(--orix-info-soft)] text-[var(--orix-text)] text-xs text-left',
        className,
      )}
    >
      <span className="flex items-center gap-2 min-w-0">
        <span className="i-ph:chats text-sm text-[var(--orix-info)] shrink-0" aria-hidden="true" />
        <span>Discuss mode answers questions but doesn&apos;t write code. Switch to Agent to build.</span>
      </span>
      <button
        type="button"
        onClick={onSwitchToAgent}
        className="px-2.5 py-1 rounded-[var(--orix-radius-control)] bg-[var(--orix-accent)] text-[var(--orix-on-accent)] text-xs font-semibold hover:bg-[var(--orix-accent-hover)] transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--orix-accent)]"
      >
        Switch to Agent
      </button>
    </div>
  );
}
