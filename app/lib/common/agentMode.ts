export const AGENT_MODE_COOKIE_KEY = 'agentMode';
export const CHAT_AGENT_MODE_SESSION_PREFIX = 'orix_chat_agent_mode:';

export type ChatModeValue = 'build' | 'discuss';
export type AgentModeLabel = 'Agent' | 'Discuss';

export interface ResolvedAgentMode {
  agentMode: boolean;
  chatMode: ChatModeValue;
  label: AgentModeLabel;
  icon: 'i-ph:robot' | 'i-ph:chats';
}

export interface ChatSessionModeContext {
  hasStoredMessages: boolean;
  chatId?: string;
  metadata?: { agentMode?: boolean } | null;
}

/**
 * Resolves initial agentMode from persisted cookie value.
 * Defaults to `true` when the cookie is absent or anything other than explicit `'false'`.
 */
export function resolveInitialAgentMode(cookieValue: string | undefined): boolean {
  return cookieValue !== 'false';
}

function readChatSessionStorageMode(chatId: string | undefined): boolean | undefined {
  if (!chatId || typeof sessionStorage === 'undefined') {
    return undefined;
  }

  try {
    const raw = sessionStorage.getItem(`${CHAT_AGENT_MODE_SESSION_PREFIX}${chatId}`);

    if (raw === 'true') {
      return true;
    }

    if (raw === 'false') {
      return false;
    }
  } catch {
    // Ignore storage unavailability (SSR / private browsing restrictions).
  }

  return undefined;
}

/**
 * Persists a chat's active agentMode strictly within this browser session (never a global cookie).
 */
export function persistChatSessionAgentMode(chatId: string | undefined, enabled: boolean): void {
  if (!chatId || typeof sessionStorage === 'undefined') {
    return;
  }

  try {
    sessionStorage.setItem(`${CHAT_AGENT_MODE_SESSION_PREFIX}${chatId}`, String(enabled));
  } catch {
    // Ignore storage write errors.
  }
}

/**
 * Resolves the mode for the active chat session:
 * - Brand-new sessions without stored messages ALWAYS start in Agent mode (`true`), ignoring cookies.
 * - Existing chats restore their stored mode from metadata or sessionStorage, defaulting to `true` if unknown.
 */
export function resolveChatSessionAgentMode(context: ChatSessionModeContext): boolean {
  if (!context.hasStoredMessages) {
    return true;
  }

  if (typeof context.metadata?.agentMode === 'boolean') {
    return context.metadata.agentMode;
  }

  const sessionValue = readChatSessionStorageMode(context.chatId);

  if (typeof sessionValue === 'boolean') {
    return sessionValue;
  }

  return true;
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
