import { tool, type ModelMessage } from 'ai';
import { z } from 'zod';
import {
  extractProjectInfo,
  getAgentCompletionProblems,
  getAgentLoopInstructions,
  getAgentLoopProgress,
  type ProjectInfo,
} from '~/lib/common/agentLoop';
import type { AnyMessage } from '~/lib/persistence/messageMigration';

const planSchema = z
  .object({
    goal: z.string().min(1).max(500),
    steps: z.array(z.string().min(1).max(250)).min(1).max(6),
    criteria: z
      .array(z.object({ id: z.string().min(1).max(40), description: z.string().min(1).max(400) }))
      .min(1)
      .max(8),
    requiresPreview: z.boolean(),
  })
  .refine(
    (plan) => new Set(plan.criteria.map((criterion) => criterion.id)).size === plan.criteria.length,
    'Criterion IDs must be unique.',
  );

export interface CreateAgentLoopOptions {
  allowReplan?: boolean;
  projectInfo?: ProjectInfo;
  maxSteps?: number;
  files?: Record<string, { type?: string; content?: string } | undefined>;
  tailPrompt?: string;
  forceStop?: boolean;

  /** True when the active request enables DeepSeek thinking or a reasoning model that rejects forced tool_choice. */
  thinkingEnabled?: boolean;
}

/** Plan and completion tools execute on the server; project effects remain in the browser. */
export function createAgentLoopTools<TaskToolName extends string = never>(
  messages: AnyMessage[],
  enabled: boolean,
  requiresPreview: boolean,
  _taskToolNames?: TaskToolName[],
  options?: CreateAgentLoopOptions,
) {
  let currentMessages = messages;

  const getLiveProjectInfo = () =>
    options?.projectInfo ?? (options?.files ? extractProjectInfo(options.files, currentMessages) : undefined);

  const tools = {
    agent_plan: tool({
      description:
        'Record a concise task plan and observable completion criteria before editing. Use stable criterion IDs. Require a preview for a web app, and preserve the existing project on follow-up requests.',
      inputSchema: planSchema,
      execute: async (plan) => {
        const liveProjectInfo = getLiveProjectInfo();

        const currentProgress = getAgentLoopProgress(currentMessages, enabled, {
          maxSteps: options?.maxSteps,
          projectInfo: liveProjectInfo,
        });

        if (currentProgress.plan && !options?.allowReplan) {
          return {
            ok: false,
            message: 'Plan already recorded; continue with project tools.',
          };
        }

        const isStaticSite = Boolean(liveProjectInfo && !liveProjectInfo.hasPackageJson);

        return {
          plan: {
            ...plan,
            requiresPreview: isStaticSite ? false : requiresPreview || plan.requiresPreview,
          },
        };
      },
    }),
    agent_complete: tool({
      description:
        'Finish the current task only after running it and passing relevant checks after the latest edit. Report every planned criterion by its exact ID. The server attaches evidence from successful project tool calls automatically; do not provide process IDs, command names, or guessed evidence IDs. Use outcome blocked with a concrete reason if completion is impossible.',
      inputSchema: z.object({
        outcome: z.enum(['complete', 'blocked']),
        summary: z.string().min(1).max(1000),
        criteria: z
          .array(
            z.object({
              id: z.string().min(1).max(40),
              evidence: z.array(z.string().min(1).max(256)).max(20).optional(),
            }),
          )
          .max(8),
      }),
      execute: async (input) => {
        if (input.outcome === 'blocked') {
          return { completed: false, blocked: true, reason: input.summary };
        }

        const liveProjectInfo = getLiveProjectInfo();

        const progress = getAgentLoopProgress(currentMessages, enabled, {
          maxSteps: options?.maxSteps,
          projectInfo: liveProjectInfo,
        });

        const problems = getAgentCompletionProblems(progress, liveProjectInfo);
        const plannedCriteria = progress.plan?.criteria ?? [];
        const plannedIds = new Set(plannedCriteria.map((criterion) => criterion.id));
        const reportedIds = new Set(input.criteria.map((criterion) => criterion.id));

        if (reportedIds.size !== input.criteria.length) {
          problems.push('Report each planned criterion exactly once.');
        }

        for (const criterion of plannedCriteria) {
          if (!reportedIds.has(criterion.id)) {
            problems.push(`Report planned criterion ${criterion.id} by its exact ID.`);
          }
        }

        for (const criterion of input.criteria) {
          if (!plannedIds.has(criterion.id)) {
            problems.push(`Criterion ${criterion.id} is not in the recorded plan.`);
          }
        }

        if (progress.evidence.length === 0) {
          problems.push('Successful project tool-call evidence is missing.');
        }

        if (problems.length > 0) {
          return {
            isError: true,
            completed: false,
            problems,
            availableEvidence: progress.evidence,
            plannedCriteria: progress.plan?.criteria.map((criterion) => criterion.id) ?? [],
            error: problems.join(' '),
          };
        }

        return {
          completed: true,
          summary: input.summary,
          criteria: plannedCriteria.map((criterion) => ({ id: criterion.id, evidence: progress.evidence })),
        };
      },
    }),
  };

  return {
    tools,
    prepareStep: ({
      steps,
      initialMessages,
      responseMessages,
      messages: stepInputMessages,
    }: {
      steps: Array<{
        toolCalls: Array<{ toolName: string; toolCallId: string; input: unknown; invalid?: boolean }>;
        toolResults: Array<{ toolCallId: string; output: unknown }>;
      }>;
      initialMessages?: ModelMessage[];
      responseMessages?: ModelMessage[];
      messages?: ModelMessage[];
      initialInstructions?: unknown;
    }): {
      messages?: ModelMessage[];
      toolChoice: 'none' | 'auto' | 'required' | { type: 'tool'; toolName: 'agent_plan' };
    } => {
      currentMessages = [
        ...messages,
        ...steps.map((step) => ({
          role: 'assistant',
          parts: [
            { type: 'step-start' },
            ...step.toolCalls.map((call) => {
              const result = step.toolResults.find((result) => result.toolCallId === call.toolCallId);
              return {
                type: `tool-${call.toolName}`,
                toolCallId: call.toolCallId,
                input: call.input,
                state: result ? 'output-available' : call.invalid ? 'output-error' : 'input-available',
                output: result?.output,
              };
            }),
          ],
        })),
      ];

      const liveProjectInfo = getLiveProjectInfo();

      const progress = getAgentLoopProgress(currentMessages, enabled, {
        maxSteps: options?.maxSteps,
        projectInfo: liveProjectInfo,
      });

      const guidance = [
        !progress.plan && options?.thinkingEnabled
          ? 'Call agent_plan first before using any other tool or writing code.'
          : '',
        getAgentLoopInstructions(progress, liveProjectInfo),
        progress.status === 'pending' && !options?.forceStop
          ? 'Use the supplied tools interface to make actual tool calls. Never print tool-call JSON or a promise to act in place of calling a tool. Follow each tool input schema exactly.'
          : '',
        options?.tailPrompt ?? '',
      ]
        .filter(Boolean)
        .join('\n\n');

      /*
       * Always reconstruct from clean AI SDK initialMessages + responseMessages so per-step
       * dynamic tails never alter system/tools prefixes and never accumulate in history.
       */
      const baseHistory: ModelMessage[] =
        initialMessages !== undefined
          ? [...initialMessages, ...(responseMessages ?? [])]
          : stepInputMessages !== undefined
            ? [...stepInputMessages]
            : [];

      const tailPatch = guidance
        ? {
            messages: [
              ...baseHistory,
              {
                role: 'user' as const,
                content: [{ type: 'text' as const, text: guidance }],
              },
            ],
          }
        : {};

      if (options?.forceStop || ['blocked', 'limited', 'ready'].includes(progress.status)) {
        return { ...tailPatch, toolChoice: 'none' as const };
      }

      if (progress.status === 'inactive') {
        return { ...tailPatch, toolChoice: 'auto' as const };
      }

      // Thinking/reasoning modes (e.g. DeepSeek thinking) return HTTP 400 for named or required tool_choice.
      if (options?.thinkingEnabled) {
        return { ...tailPatch, toolChoice: 'auto' as const };
      }

      if (!progress.plan) {
        return {
          ...tailPatch,
          toolChoice: { type: 'tool' as const, toolName: 'agent_plan' as const },
        };
      }

      return {
        ...tailPatch,
        toolChoice: 'required' as const,
      };
    },
  };
}
