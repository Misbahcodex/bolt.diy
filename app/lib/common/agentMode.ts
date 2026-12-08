export const AGENT_MODE_COOKIE_KEY = 'agentMode';

export type ChatModeValue = 'build' | 'discuss';
export type AgentModeLabel = 'Agent' | 'Discuss';

export interface ResolvedAgentMode {
  agentMode: boolean;
  chatMode: ChatModeValue;
  label: AgentModeLabel;
  icon: 'i-ph:robot' | 'i-ph:chats';
}

/**
 * Resolves initial agentMode from persisted cookie value.
 * Defaults to `true` when the cookie is absent or anything other than explicit `'false'`.
 */
export function resolveInitialAgentMode(cookieValue: string | undefined): boolean {
  return cookieValue !== 'false';
}

/**
 * Maps `agentMode` to synchronized request payload fields (`agentMode`, `chatMode`)
 * and UI display state (`label`, `icon`) from one source of truth.
 */
export function resolveModeState(agentMode: boolean): ResolvedAgentMode {
  return agentMode
    ? {
        agentMode: true,
        chatMode: 'build',
        label: 'Agent',
        icon: 'i-ph:robot',
      }
    : {
        agentMode: false,
        chatMode: 'discuss',
        label: 'Discuss',
        icon: 'i-ph:chats',
      };
}
