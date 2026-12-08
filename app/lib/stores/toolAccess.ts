import { create } from 'zustand';
import { isToolAccessMode, type ToolAccessMode } from '~/lib/common/toolApproval';

export type { ToolAccessMode };

const TOOL_ACCESS_MODE_KEY = 'tool_access_mode';
const DEFAULT_TOOL_ACCESS_MODE: ToolAccessMode = 'smart';

function getInitialMode(): ToolAccessMode {
  if (typeof window === 'undefined') {
    return DEFAULT_TOOL_ACCESS_MODE;
  }

  const stored = window.localStorage.getItem(TOOL_ACCESS_MODE_KEY);

  return isToolAccessMode(stored) ? stored : DEFAULT_TOOL_ACCESS_MODE;
}

type ToolAccessStore = {
  mode: ToolAccessMode;
  setMode: (mode: ToolAccessMode) => void;
};

export const useToolAccessStore = create<ToolAccessStore>((set) => ({
  mode: getInitialMode(),
  setMode: (mode) => {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(TOOL_ACCESS_MODE_KEY, mode);
    }

    set({ mode });
  },
}));
