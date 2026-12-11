import { tool, type ModelMessage } from 'ai';
import { z } from 'zod';
import { getWebResearchInstructions } from './prompt-web-tools';
import {
  extractProjectInfo,
  getAgentCompletionProblems,
  getAgentLoopInstructions,
  getAgentLoopProgress,
  type ProjectInfo,
} from '~/lib/common/agentLoop';
import type { AnyMessage } from '~/lib/persistence/messageMigration';
import { getProjectToolNames, projectToolDefinitions } from '~/lib/runtime/projectMcp.shared';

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

export type AgentToolChoiceKind = 'auto' | 'required' | 'named' | 'none';
export type AgentStepToolChoice = 'none' | 'auto' | 'required' | { type: 'tool'; toolName: 'agent_plan' };

export function resolveAgentToolChoice(
  progress: Pick<ReturnType<typeof getAgentLoopProgress>, 'status' | 'plan'>,
  options?: { forceStop?: boolean; thinkingEnabled?: boolean },
): AgentStepToolChoice {
  if (options?.forceStop || ['blocked', 'limited', 'ready'].includes(progress.status)) {
    return 'none';
  }

  if (progress.status === 'inactive') {
    return 'auto';
  }

  // Thinking/reasoning modes (e.g. DeepSeek thinking) return HTTP 400 for named or required tool_choice.
  if (options?.thinkingEnabled) {
    return 'auto';
  }

  if (!progress.plan) {
    return { type: 'tool', toolName: 'agent_plan' };
  }

  return 'required';
}

export function getAgentToolChoiceKind(choice: AgentStepToolChoice): AgentToolChoiceKind {
  return typeof choice === 'object' ? 'named' : choice;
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

  const initialProgress = getAgentLoopProgress(messages, enabled, {
    maxSteps: options?.maxSteps,
    projectInfo: getLiveProjectInfo(),
  });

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
        'Finish the current task only after all planned files are written, the app runs, and checks pass after the latest edit. Report every planned criterion by its exact ID. The server attaches evidence from successful project tool calls automatically; do not provide process IDs, command names, or guessed evidence IDs. Use outcome blocked ONLY for a hard external blocker (missing credentials, denied permission, or broken environment), never because multiple files or sections remain.',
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
    initialProgress,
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
      toolChoice: AgentStepToolChoice;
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

      const toolChoice = resolveAgentToolChoice(progress, {
        forceStop: options?.forceStop,
        thinkingEnabled: options?.thinkingEnabled,
      });

      return {
        ...tailPatch,
        toolChoice,
      };
    },
  };
}

export interface BuildAgentChatRequestConfigOptions {
  messages: AnyMessage[];
  chatMode?: 'build' | 'discuss';
  agentLoopEnabled: boolean;
  starterBuildActive: boolean;
  agentLoopActive: boolean;
  webSearchEnabled?: boolean;
  files?: Record<string, { type?: string; content?: string } | undefined>;
  projectInfo?: ProjectInfo;
  maxSteps?: number;
  forceStop?: boolean;
  tailPrompt?: string;
  thinkingEnabled?: boolean;
  allowReplan?: boolean;
  mcpTools?: Record<string, unknown>;
  pluginTools?: Record<string, unknown>;
  browserUseToolNames?: string[];
}

/**
 * Shared production builder for sorted tools, prepareStep hook, and system web-research
 * instructions used by both `/api/chat` and the cache simulation runner.
 */
export function buildAgentChatRequestConfig(opts: BuildAgentChatRequestConfigOptions) {
  const mcpTools = opts.mcpTools ?? {};
  const pluginTools = opts.pluginTools ?? {};
  const resolvedChatMode = opts.chatMode ?? 'build';

  const projectTools =
    resolvedChatMode === 'build'
      ? Object.fromEntries(
          getProjectToolNames(opts.webSearchEnabled ?? true).map((name) => [name, projectToolDefinitions[name]]),
        )
      : {};

  const agentLoop = createAgentLoopTools(
    opts.messages,
    opts.agentLoopEnabled,
    opts.starterBuildActive,
    [...Object.keys(mcpTools), ...Object.keys(projectTools), ...Object.keys(pluginTools)],
    {
      allowReplan: opts.allowReplan,
      files: opts.files,
      projectInfo: opts.projectInfo,
      maxSteps: opts.maxSteps,
      forceStop: opts.forceStop,
      tailPrompt: opts.tailPrompt,
      thinkingEnabled: opts.thinkingEnabled,
    },
  );

  const agentTools = opts.agentLoopActive ? agentLoop.tools : {};

  const pluginAndProjectToolNames = [
    ...Object.keys(projectTools),
    ...Object.keys(pluginTools),
    ...Object.keys(agentTools),
  ];

  const collisions = pluginAndProjectToolNames.filter(
    (name, index) => name in mcpTools || pluginAndProjectToolNames.indexOf(name) !== index,
  );

  if (collisions.length > 0) {
    throw new Error(`Built-in MCP tool name conflict: ${collisions.join(', ')}`);
  }

  const rawTools = { ...mcpTools, ...projectTools, ...pluginTools, ...agentTools };

  const tools = Object.fromEntries(
    Object.keys(rawTools)
      .sort((a, b) => a.localeCompare(b))
      .map((name) => [name, rawTools[name as keyof typeof rawTools]]),
  );

  const system = getWebResearchInstructions({
    browserUseToolNames: opts.browserUseToolNames ?? [],
    webToolNames: Object.keys(projectTools).filter((toolName) => toolName === 'web_search' || toolName === 'web_fetch'),
  });

  const hasTools = Object.keys(tools).length > 0;
  const prepareStep = opts.agentLoopActive ? agentLoop.prepareStep : undefined;

  const initialToolChoiceKind: AgentToolChoiceKind = !hasTools
    ? 'none'
    : !opts.agentLoopActive
      ? 'auto'
      : getAgentToolChoiceKind(
          resolveAgentToolChoice(agentLoop.initialProgress, {
            forceStop: opts.forceStop,
            thinkingEnabled: opts.thinkingEnabled,
          }),
        );

  return {
    projectTools,
    agentTools,
    agentLoop,
    tools,
    prepareStep,
    initialToolChoiceKind,
    system,
    hasTools,
  };
}
