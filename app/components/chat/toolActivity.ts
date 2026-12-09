import { isToolUIPart, lastAssistantMessageIsCompleteWithToolCalls, type UIMessage } from 'ai';
import {
  didLastStepEndOnProse,
  evaluateCompletion,
  getAgentLoopProgress,
  MAX_NUDGES_PER_TURN,
  type ProjectInfo,
} from '~/lib/common/agentLoop';
import {
  getMessageParts,
  getToolName,
  getToolOutput,
  getToolState,
  type AnyMessage,
} from '~/lib/persistence/messageMigration';
import { isProcessRunningStatus } from '~/lib/runtime/projectMcp.shared';
import { TOOL_EXECUTION_DENIED, TOOL_EXECUTION_ERROR, TOOL_NO_EXECUTE_FUNCTION } from '~/utils/constants';

export { MAX_NUDGES_PER_TURN } from '~/lib/common/agentLoop';

export type TurnContinuationDecision =
  { action: 'tool-results' } | { action: 'nudge'; missing: string[] } | { action: 'stop' };

export function decideTurnContinuation(params: {
  messages: UIMessage[];
  chatMode: 'build' | 'discuss';
  agentMode: boolean;
  projectInfo: ProjectInfo;
  previewReady?: boolean;
  nudgeCount: number;
  aborted: boolean;
  endedWithError: boolean;
  endedWithBudgetExceeded: boolean;
  maxSteps?: number;
}): TurnContinuationDecision {
  if (params.aborted || params.endedWithError || params.endedWithBudgetExceeded) {
    return { action: 'stop' };
  }

  if (shouldContinueAfterToolResults({ messages: params.messages })) {
    return { action: 'tool-results' };
  }

  if (params.chatMode !== 'build' || !params.agentMode) {
    return { action: 'stop' };
  }

  if (!didLastStepEndOnProse(params.messages as unknown as AnyMessage[])) {
    return { action: 'stop' };
  }

  if (params.nudgeCount >= MAX_NUDGES_PER_TURN) {
    return { action: 'stop' };
  }

  const rawProgress = getAgentLoopProgress(params.messages as unknown as AnyMessage[], true, {
    maxSteps: params.maxSteps,
    projectInfo: params.projectInfo,
  });

  const progress = params.previewReady ? { ...rawProgress, previewReady: true } : rawProgress;

  if (progress.status !== 'pending' || !progress.plan) {
    return { action: 'stop' };
  }

  const evaluation = evaluateCompletion(progress, params.projectInfo);

  if (evaluation.complete) {
    return { action: 'stop' };
  }

  return { action: 'nudge', missing: evaluation.missing };
}

/**
 * Drops only an empty failed trailing assistant stub when retrying/continuing after
 * an interrupted stream, preserving all user prompts and completed file tool results.
 */
export function pruneFailedTrailingMessage(messages: UIMessage[]): UIMessage[] {
  const last = messages.at(-1);

  if (!last || last.role !== 'assistant') {
    return messages;
  }

  const parts = getMessageParts(last) ?? [];

  const hasPreservableWork = parts.some((part) => {
    if (part.type === 'text' && typeof (part as { text?: unknown }).text === 'string') {
      return ((part as { text: string }).text ?? '').trim().length > 0;
    }

    if (isToolUIPart(part as Parameters<typeof isToolUIPart>[0])) {
      const state = getToolState(part);
      return state === 'output-available' || state === 'input-available';
    }

    return false;
  });

  return hasPreservableWork ? messages : messages.slice(0, -1);
}

export function shouldContinueAfterToolResults({ messages }: { messages: UIMessage[] }) {
  if (!lastAssistantMessageIsCompleteWithToolCalls({ messages })) {
    return false;
  }

  // The server can retry invalid calls within its step limit. An error-only step must not start a fresh request.
  const parts = messages.at(-1)!.parts;
  const stepStart = parts.findLastIndex((part) => part.type === 'step-start');

  return parts
    .slice(stepStart + 1)
    .some((part) => isToolUIPart(part) && !part.providerExecuted && part.state === 'output-available');
}

export function getToolDisplayState(part: unknown) {
  const state = getToolState(part);
  const rawOutput = getToolOutput(part);
  const output = rawOutput && typeof rawOutput === 'object' ? (rawOutput as Record<string, unknown>) : {};

  if (
    state === 'output-error' ||
    state === 'output-denied' ||
    output.isError === true ||
    output.blocked === true ||
    [TOOL_EXECUTION_DENIED, TOOL_EXECUTION_ERROR, TOOL_NO_EXECUTE_FUNCTION].includes(rawOutput as any) ||
    (output.status === 'exited' && typeof output.exitCode === 'number' && output.exitCode !== 0)
  ) {
    return 'output-error';
  }

  if (
    state === 'output-available' &&
    (output.status === 'port-ready' || isProcessRunningStatus(output.status)) &&
    ['project_run_command', 'project_get_process_output'].includes(getToolName(part) ?? '')
  ) {
    return 'process-running';
  }

  return state;
}

export function getToolDisplayError(part: unknown): string | undefined {
  if (getToolDisplayState(part) !== 'output-error') {
    return undefined;
  }

  const output = getToolOutput(part);

  if (output && typeof output === 'object') {
    if ('reason' in output && typeof output.reason === 'string') {
      return output.reason;
    }

    if ('error' in output && typeof output.error === 'string') {
      return output.error;
    }

    if ('exitCode' in output && typeof output.exitCode === 'number') {
      return `Command exited with code ${output.exitCode}.`;
    }
  }

  if (part && typeof part === 'object' && 'errorText' in part && typeof part.errorText === 'string') {
    return part.errorText;
  }

  return typeof output === 'string' ? output : 'Tool execution failed.';
}
