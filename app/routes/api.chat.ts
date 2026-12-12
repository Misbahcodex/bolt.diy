import { createUIMessageStreamResponse, generateId, isStepCount, toUIMessageStream, type UIMessage } from 'ai';
import {
  consumePlanRateLimit,
  extractGatewayEndUsage,
  isManagedAiMode,
  PUBLIC_GATEWAY_PROVIDER_LABEL,
  redactSensitiveText,
  resolveAutoPilotRoute,
  resolveDeepSeekThinkingType,
  tierToPolicyId,
  type AutoPilotRoutingDecision,
} from '~/lib/.server/ai-gateway';
import { runInBackground } from '~/lib/.server/api/background';
import { createChatUIMessageStream } from '~/lib/.server/api/chat-stream';
import {
  ApiError,
  isAbortError,
  toApiErrorResponse,
  toMissingCredentialError,
  toSafeStreamErrorMessage,
} from '~/lib/.server/api/errors';
import { validateByokProviderSettingsBaseUrls } from '~/lib/.server/api/proxy-helpers';
import { readJsonBody } from '~/lib/.server/api/read-body';
import {
  REQUEST_LIMITS,
  asDesignScheme,
  asFileMap,
  asMessages,
  chatRequestSchema,
  parseBody,
} from '~/lib/.server/api/schemas';
import { withAuthenticatedApi, type AuthenticatedRouteArgs } from '~/lib/.server/auth/guard';
import {
  addChatTurnUsage,
  claimChatTurnContinuation,
  createChatTurn,
  createCreditReservationSession,
  ensureMinimumCreditBalance,
  getTierCreditCost,
  getUserPlanTier,
  recordContinuationAuditLog,
  resolveChatTurnTerminalStatus,
  TURN_BUDGET_EXCEEDED_MESSAGE,
  type ChatTurnRecord,
} from '~/lib/.server/billing';
import { getTurnLimits } from '~/lib/.server/billing/turns';
import { buildAgentChatRequestConfig } from '~/lib/.server/llm/agent-loop';
import { createAgentStreamRecovery } from '~/lib/.server/llm/agent-stream';
import { isReasoningModel, MAX_RESPONSE_SEGMENTS, MAX_TOKENS, type FileMap } from '~/lib/.server/llm/constants';
import { getRecentChatStart, shouldOptimizeRequestContext } from '~/lib/.server/llm/context-optimization';
import { createSummary } from '~/lib/.server/llm/create-summary';
import { repairProjectPatchCall } from '~/lib/.server/llm/project-tool-input';
import { getFilePaths, selectContext } from '~/lib/.server/llm/select-context';
import { streamText, type StreamingOptions } from '~/lib/.server/llm/stream-text';
import { extractPropertiesFromMessage } from '~/lib/.server/llm/utils';
import { getApiKeysFromCookie, getProviderSettingsFromCookie } from '~/lib/api/cookies';
import {
  buildCompletionNudgePrompt,
  countProseStepsInCurrentTurn,
  didLastStepEndOnProse,
  evaluateCompletion,
  extractProjectInfo,
  getAgentLoopProgress,
  MAX_NUDGES_PER_TURN,
  resolveAgentStepBudgets,
} from '~/lib/common/agentLoop';
import { CONTINUE_PROMPT } from '~/lib/common/prompts/prompts';
import { getStarterBuildProgress } from '~/lib/common/starterBuild';
import { createMessage, getMessageText } from '~/lib/persistence/messageMigration';
import { getPluginToolDescriptions, getPluginTools } from '~/lib/plugins/adapters';
import { projectToolDefinitions } from '~/lib/runtime/projectMcp.shared';
import { MCPService } from '~/lib/services/mcpService';
import type { ContextAnnotation, ProgressAnnotation, ToolCallAnnotation } from '~/types/context';
import type { IProviderSetting } from '~/types/model';
import { WORK_DIR } from '~/utils/constants';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('api.chat');

interface StreamEndStepLike {
  text?: string;
  toolCalls?: Array<{ toolName: string; toolCallId: string; input: unknown; invalid?: boolean }>;
  toolResults?: Array<{ toolCallId: string; output: unknown }>;
}

function buildPostStreamAgentMessages(
  baseMessages: UIMessage[],
  steps: StreamEndStepLike[] | undefined,
  finalText: string | undefined,
): Array<Record<string, unknown>> {
  const result: Array<Record<string, unknown>> = baseMessages.map((msg) => ({ ...msg }));

  if (Array.isArray(steps) && steps.length > 0) {
    const parts: Array<Record<string, unknown>> = [];

    let anyTextInSteps = false;

    steps.forEach((step, idx) => {
      parts.push({ type: 'step-start' });

      const stepText = typeof step.text === 'string' && step.text.trim().length > 0 ? step.text : '';

      if (stepText) {
        anyTextInSteps = true;
        parts.push({ type: 'text', text: stepText });
      } else if (idx === steps.length - 1 && !anyTextInSteps && typeof finalText === 'string' && finalText.trim()) {
        parts.push({ type: 'text', text: finalText });
      }

      const toolCalls = Array.isArray(step.toolCalls) ? step.toolCalls : [];
      const toolResults = Array.isArray(step.toolResults) ? step.toolResults : [];

      for (const call of toolCalls) {
        const matchedResult = toolResults.find((res) => res.toolCallId === call.toolCallId);
        parts.push({
          type: `tool-${call.toolName}`,
          toolCallId: call.toolCallId,
          input: call.input,
          state: matchedResult ? 'output-available' : call.invalid ? 'output-error' : 'input-available',
          output: matchedResult?.output,
        });
      }
    });

    if (parts.length > 0) {
      result.push({
        id: 'post-stream-assistant',
        role: 'assistant',
        parts,
      });
    }

    return result;
  }

  if (typeof finalText === 'string' && finalText.trim().length > 0) {
    result.push({
      id: 'post-stream-assistant',
      role: 'assistant',
      parts: [{ type: 'step-start' }, { type: 'text', text: finalText }],
    });
  }

  return result;
}

export const action = withAuthenticatedApi(chatAction, {
  allowedMethods: ['POST'],
});

async function chatAction({ auth, context, request }: AuthenticatedRouteArgs) {
  const cloudflareEnv = (context as unknown as { cloudflare?: { env?: Env } })?.cloudflare?.env;
  const managedMode = isManagedAiMode(cloudflareEnv);
  const requestId = crypto.randomUUID();

  /*
   * Validation happens before any provider work, not inside the try block below.
   * `request.json<T>()` only asserts a TypeScript type — at runtime a crafted
   * body with `maxLLMSteps: 100000` or an unbounded `files` map sailed straight
   * into streamText. This reads the body under a byte budget, then checks it
   * against a schema, so malformed input costs one parse and no model calls.
   */
  const rawBody = await readJsonBody(request, { maxBytes: REQUEST_LIMITS.MAX_CHAT_BODY_BYTES });

  let body;

  try {
    body = parseBody(chatRequestSchema, rawBody, 'chat');
  } catch (error) {
    return toApiErrorResponse(error);
  }

  const {
    promptId,
    contextOptimization,
    supabase,
    chatMode,
    agentMode,
    maxLLMSteps,
    webSearchEnabled = true,
    connectorEnabled,
    conversationId,
  } = body;

  const messages = asMessages(body.messages);
  const starterBuild = chatMode === 'build' ? getStarterBuildProgress(messages) : getStarterBuildProgress([]);
  const agentLoopEnabled = chatMode === 'build' && (agentMode || starterBuild.status !== 'inactive');
  const files = asFileMap(body.files);
  const initialProjectInfo = extractProjectInfo(files, messages);

  const initialAgentProgress = getAgentLoopProgress(messages, agentLoopEnabled, {
    projectInfo: initialProjectInfo,
  });

  const designScheme = asDesignScheme(body.designScheme);

  const cookieHeader = request.headers.get('Cookie');
  const apiKeys = managedMode ? {} : getApiKeysFromCookie(cookieHeader);

  const providerSettings: Record<string, IProviderSetting> = managedMode
    ? {}
    : getProviderSettingsFromCookie(cookieHeader);

  if (!managedMode) {
    try {
      validateByokProviderSettingsBaseUrls(providerSettings);
    } catch (error) {
      return toApiErrorResponse(
        new ApiError(error instanceof Error ? error.message : 'Invalid provider baseUrl', {
          status: 400,
          code: 'invalid_request',
          isRetryable: false,
        }),
      );
    }
  }

  /*
   * SwitchableStream is no longer used: its .switches counter was the only
   * thing read and it never advanced, which left the MAX_RESPONSE_SEGMENTS guard
   * dead. Continuation segments are now counted explicitly below.
   */

  const cumulativeUsage = {
    completionTokens: 0,
    promptTokens: 0,
    totalTokens: 0,
  };

  const requestStartedAt = Date.now();

  let progressCounter: number = 1;

  const idempotencyKey = request.headers.get('X-Idempotency-Key')?.trim() || `chat:${auth.user.id}:${requestId}`;
  const totalMessageContent = messages.reduce((acc, message) => acc + getMessageText(message), '');
  const latestUserMessage = [...messages].reverse().find((m) => m.role === 'user');
  const latestUserPromptText = latestUserMessage ? getMessageText(latestUserMessage) : '';

  let creditSession: Awaited<ReturnType<typeof createCreditReservationSession>> | null = null;
  let autoPilotDecision: AutoPilotRoutingDecision | null = null;
  let claimedTurn: ChatTurnRecord | null = null;
  let activeTurn: ChatTurnRecord | null = null;
  let isAuthenticatedTurnContinuation = false;
  let finalizedTurnAccounting = false;
  let mainStreamErrored = false;
  let sawGatewayOutputChunk = false;
  let endRecordedGatewaySegments = 0;
  let cleanupAbortListener: () => void = () => undefined;

  const continuationGatewayMeta = {
    provider: PUBLIC_GATEWAY_PROVIDER_LABEL as string,
    model: 'autopilot-tier-2' as string,
    cacheReadTokens: 0,
    cacheMissTokens: 0,
    hasCacheMetrics: false,
  };

  const applyGatewayCacheMetadata = (meta: {
    provider: string;
    model: string;
    cacheReadTokens: number | null;
    cacheMissTokens?: number | null;
    inputTokens: number | null;
  }) => {
    continuationGatewayMeta.provider = meta.provider;
    continuationGatewayMeta.model = meta.model;

    if (typeof meta.cacheReadTokens === 'number' && Number.isFinite(meta.cacheReadTokens)) {
      continuationGatewayMeta.hasCacheMetrics = true;
      continuationGatewayMeta.cacheReadTokens += Math.max(0, meta.cacheReadTokens);
    }

    if (typeof meta.cacheMissTokens === 'number' && Number.isFinite(meta.cacheMissTokens)) {
      continuationGatewayMeta.hasCacheMetrics = true;
      continuationGatewayMeta.cacheMissTokens += Math.max(0, meta.cacheMissTokens);
    } else if (typeof meta.cacheReadTokens === 'number' && typeof meta.inputTokens === 'number') {
      continuationGatewayMeta.cacheMissTokens += Math.max(0, meta.inputTokens - Math.max(0, meta.cacheReadTokens));
    }
  };

  try {
    if (managedMode) {
      const planTier = await getUserPlanTier(auth.user.id, context);

      if (body.turnId) {
        const claim = await claimChatTurnContinuation({
          turnId: body.turnId,
          userId: auth.user.id,
          context,
        });

        if (claim.outcome === 'budget_exceeded') {
          const budgetTurnId = claim.turn.turnId;
          const textPartId = generateId();

          const budgetStream = createChatUIMessageStream(messages, {
            execute({ writer }) {
              writer.write({
                type: 'data-turn',
                data: { turnId: budgetTurnId, status: 'budget_exceeded' },
                transient: true,
              });
              writer.write({ type: 'start-step' });
              writer.write({ type: 'text-start', id: textPartId });
              writer.write({ type: 'text-delta', id: textPartId, delta: TURN_BUDGET_EXCEEDED_MESSAGE });
              writer.write({ type: 'text-end', id: textPartId });
              writer.write({ type: 'finish-step' });
              writer.write({ type: 'finish' });
            },
          });

          return createUIMessageStreamResponse({ stream: budgetStream });
        }

        if (claim.outcome === 'claimed') {
          claimedTurn = claim.turn;
          activeTurn = claim.turn;
          isAuthenticatedTurnContinuation = true;
          continuationGatewayMeta.model = `autopilot-tier-${claim.turn.tier}`;
          autoPilotDecision = {
            tier: claim.turn.tier,
            policyId: tierToPolicyId(claim.turn.tier),
            tierCredits: 0,
            planTier,
            source: 'turn-continuation',
            reason: 'server_tracked_turn_continuation',
            wordCount: 0,
            fileCount: Object.keys(files ?? {}).length,
          };
        }
      }

      if (!isAuthenticatedTurnContinuation) {
        await consumePlanRateLimit(auth.user.id, '/api/chat', cloudflareEnv, planTier);
        await ensureMinimumCreditBalance({
          userId: auth.user.id,
          minCredits: getTierCreditCost(1, context),
          context,
        });

        autoPilotDecision = await resolveAutoPilotRoute({
          promptText: latestUserPromptText,
          fileCount: Object.keys(files ?? {}).length,
          chatMode,
          requestedTier: body.requestedTier,
          deepReasoning: body.deepReasoning,
          isContinuation: false,
          planTier,
          userId: auth.user.id,
          requestId,
          serverEnv: cloudflareEnv,
          abortSignal: request.signal,
        });
      }
    }

    if (!isAuthenticatedTurnContinuation) {
      creditSession = await createCreditReservationSession({
        userId: auth.user.id,
        conversationId,
        endpoint: '/api/chat',
        provider: PUBLIC_GATEWAY_PROVIDER_LABEL,
        model: autoPilotDecision ? `autopilot-tier-${autoPilotDecision.tier}` : 'byok',
        estimatedPromptChars: totalMessageContent.length,
        ...(autoPilotDecision
          ? {
              tier: autoPilotDecision.tier,
              fixedCreditCost: autoPilotDecision.tierCredits,
              routingSource: autoPilotDecision.source,
              planTier: autoPilotDecision.planTier,
              classifierUsage: autoPilotDecision.classifierUsage,
            }
          : {}),
        idempotencyKey,
        request,
        context,
      });

      if (managedMode && autoPilotDecision) {
        activeTurn = await createChatTurn({
          userId: auth.user.id,
          tier: autoPilotDecision.tier,
          creditsCharged: creditSession.reservation?.amountReserved ?? autoPilotDecision.tierCredits,
          context,
        });

        if (activeTurn) {
          creditSession.setTurnId(activeTurn.turnId);
        }
      }
    }

    const activeTurnId = activeTurn?.turnId ?? null;
    const turnLimits = getTurnLimits(context);
    const totalTurnTokens = claimedTurn ? claimedTurn.totalInputTokens + claimedTurn.totalOutputTokens : 0;

    let recordedTurnUsage = false;
    let recordedContinuationAudit = false;

    const getTurnTokenDeltas = () => {
      const clf = autoPilotDecision?.classifierUsage;
      const classifierIn = clf?.inputTokens ?? 0;
      const classifierOut = clf?.outputTokens ?? 0;

      const clfCacheHit =
        clf && typeof clf.cacheReadTokens === 'number' && Number.isFinite(clf.cacheReadTokens)
          ? Math.min(classifierIn, Math.max(0, Math.round(clf.cacheReadTokens)))
          : 0;
      const clfCacheMiss =
        clf && typeof clf.cacheMissTokens === 'number' && Number.isFinite(clf.cacheMissTokens)
          ? Math.max(0, Math.round(clf.cacheMissTokens))
          : Math.max(0, classifierIn - clfCacheHit);

      const genCacheHit = continuationGatewayMeta.hasCacheMetrics
        ? Math.min(cumulativeUsage.promptTokens, Math.max(0, Math.round(continuationGatewayMeta.cacheReadTokens)))
        : 0;
      const genCacheMiss = continuationGatewayMeta.hasCacheMetrics
        ? Math.max(0, Math.round(continuationGatewayMeta.cacheMissTokens))
        : Math.max(0, cumulativeUsage.promptTokens - genCacheHit);

      return {
        turnInputDelta: cumulativeUsage.promptTokens + classifierIn,
        turnOutputDelta: cumulativeUsage.completionTokens + classifierOut,
        turnCacheHitDelta: genCacheHit + clfCacheHit,
        turnCacheMissDelta: genCacheMiss + clfCacheMiss,
      };
    };

    const recordTurnUsageAndContinuationAudit = async (params: {
      terminalStatus?: 'completed' | 'budget_exceeded' | 'failed' | null;
      statusCode: number;
    }): Promise<ChatTurnRecord | null> => {
      const { turnInputDelta, turnOutputDelta, turnCacheHitDelta, turnCacheMissDelta } = getTurnTokenDeltas();

      let updatedTurn: ChatTurnRecord | null = null;

      if (activeTurnId && !recordedTurnUsage) {
        recordedTurnUsage = true;
        updatedTurn = await addChatTurnUsage({
          turnId: activeTurnId,
          userId: auth.user.id,
          inputTokens: turnInputDelta,
          outputTokens: turnOutputDelta,
          cacheHitTokens: turnCacheHitDelta,
          cacheMissTokens: turnCacheMissDelta,
          terminalStatus: params.terminalStatus ?? null,
          context,
        });
      }

      if (isAuthenticatedTurnContinuation && activeTurnId && claimedTurn && !recordedContinuationAudit) {
        recordedContinuationAudit = true;
        await recordContinuationAuditLog({
          userId: auth.user.id,
          conversationId,
          turnId: activeTurnId,
          tier: claimedTurn.tier,
          planTier: autoPilotDecision?.planTier,
          turnCreditsCharged: claimedTurn.creditsCharged,
          endpoint: '/api/chat',
          provider: continuationGatewayMeta.provider,
          model: continuationGatewayMeta.model,
          inputTokens: cumulativeUsage.promptTokens,
          outputTokens: cumulativeUsage.completionTokens,
          cacheReadTokens: continuationGatewayMeta.hasCacheMetrics ? continuationGatewayMeta.cacheReadTokens : null,
          cacheMissTokens: continuationGatewayMeta.hasCacheMetrics ? continuationGatewayMeta.cacheMissTokens : null,
          totalTokens: cumulativeUsage.totalTokens,
          durationMs: Date.now() - requestStartedAt,
          statusCode: params.statusCode,
          request,
          context,
        });
      }

      return updatedTurn;
    };

    const onClientAbort = () => {
      if (finalizedTurnAccounting || (!creditSession && !activeTurnId)) {
        return;
      }

      finalizedTurnAccounting = true;

      const activeCreditSession = creditSession;

      runInBackground(
        context,
        async () => {
          await activeCreditSession?.finalizeOnStreamEnd(true, mainStreamErrored ? 'error' : 'aborted');

          const terminalStatus = resolveChatTurnTerminalStatus({
            aborted: true,
            errored: mainStreamErrored,
            cancelled: activeCreditSession?.cancelled,
          });

          await recordTurnUsageAndContinuationAudit({
            terminalStatus,
            statusCode: activeCreditSession ? (activeCreditSession.cancelled ? 499 : 200) : 499,
          });
        },
        'chat.onClientAbort',
      );
    };

    cleanupAbortListener = () => {
      request.signal?.removeEventListener('abort', onClientAbort);
    };

    if (request.signal?.aborted) {
      onClientAbort();
    } else {
      request.signal?.addEventListener('abort', onClientAbort, { once: true });
    }

    const stepBudgets = resolveAgentStepBudgets({
      agentLoopEnabled,
      requestedMaxSteps: maxLLMSteps,
      stepsUsed: initialAgentProgress.steps,
      maxContinuationsPerTurn: turnLimits.maxContinuationsPerTurn,
      continuationCount: claimedTurn?.continuationCount ?? 0,
      maxTokensPerTurn: turnLimits.maxTokensPerTurn,
      totalTurnTokens,
    });
    const agentProgress = getAgentLoopProgress(messages, agentLoopEnabled, {
      maxSteps: stepBudgets.effectiveMaxAgentSteps,
      projectInfo: initialProjectInfo,
    });

    // Managed mode: disable user MCP and Browser Use Cloud connectors until per-request connector architecture is implemented.
    const mcpService = !managedMode ? MCPService.getInstance() : null;
    logger.debug(`Total message length: ${totalMessageContent.split(' ').length}, words`);

    /*
     * Counts model responses, including the initial response. This used to read SwitchableStream.switches,
     * which is only incremented by switchSource() and is never called, so the
     * MAX_RESPONSE_SEGMENTS guard was dead and a model that kept returning
     * finishReason 'length' could recurse without bound.
     */
    let responseSegments = 1;

    /*
     * Single chunk observer shared by the initial and continuation segments.
     * v7 exposes one stream per streamText call, so progress is observed through
     * onChunk rather than by iterating the stream alongside the UI merge.
     */
    const observeChunk = ({ chunk }: { chunk: unknown }) => {
      const part = chunk as { type?: string; error?: unknown };

      if (!sawGatewayOutputChunk) {
        creditSession?.recordStreamedOutputChunk(chunk);
      }

      if (part.type === 'error') {
        const isClientAbort = Boolean(request.signal?.aborted || isAbortError(part.error));

        if (!isClientAbort) {
          mainStreamErrored = true;
        }

        const err = part.error;
        const message = err instanceof Error ? err.message : err ? String(err) : 'unknown error';

        const details =
          err && typeof err === 'object'
            ? JSON.stringify(err, Object.getOwnPropertyNames(err))
            : String(err ?? 'unknown error');

        logger.error(`Streaming provider error: ${redactSensitiveText(message)}`);
        logger.error(`Streaming provider error details: ${redactSensitiveText(details)}`);
      } else if (
        part.type === 'text-delta' ||
        part.type === 'reasoning-delta' ||
        part.type === 'tool-input-start' ||
        part.type === 'tool-call'
      ) {
        // A later failover target or retry emitted output, so an earlier attempt's error chunk recovered.
        mainStreamErrored = false;
      }
    };

    const uiStream = createChatUIMessageStream(messages, {
      async execute({ writer }) {
        if (request.signal?.aborted) {
          onClientAbort();
          return;
        }

        if (activeTurnId) {
          writer.write({
            type: 'data-turn',
            data: { turnId: activeTurnId, status: activeTurn?.status ?? 'active' },
            transient: true,
          });
        }

        const filePaths = getFilePaths(files || {});

        let filteredFiles: FileMap | undefined = undefined;
        let summary: string | undefined = undefined;

        const isInitialTemplateRequest = messages.some(
          (message) =>
            message.role === 'assistant' &&
            /<boltArtifact\b[^>]*\bid=["']imported-files["']/i.test(getMessageText(message)),
        );

        const processedMessages =
          chatMode === 'build' && mcpService
            ? await mcpService.processToolInvocations(messages, writer, {
                browserUseCloudEnabled: connectorEnabled?.browserUseCloud === true,
                disabledTools: Object.entries(body.toolEnabled ?? {})
                  .filter(([, enabled]) => !enabled)
                  .map(([toolName]) => toolName),
              })
            : messages;

        const messageSliceId = getRecentChatStart(processedMessages);

        if (
          shouldOptimizeRequestContext({
            enabled: contextOptimization,
            agentLoopEnabled,
            isInitialTemplateRequest,
            hasFiles: filePaths.length > 0,
          })
        ) {
          logger.debug('Generating Chat Summary');
          writer.write({
            type: 'data-progress',
            data: {
              type: 'progress',
              label: 'summary',
              status: 'in-progress',
              order: progressCounter++,
              message: 'Analysing Request',
            } satisfies ProgressAnnotation,
          });

          // Create a summary of the chat
          console.log(`Messages count: ${processedMessages.length}`);

          summary = await createSummary({
            messages: [...processedMessages],
            env: cloudflareEnv,
            apiKeys,
            providerSettings,
            promptId,
            contextOptimization,
            userId: auth.user.id,
            requestId,
            onFinish(resp) {
              if (resp.usage) {
                logger.debug('createSummary token usage', JSON.stringify(resp.usage));

                const outTok = (resp.usage as any)?.outputTokens || 0;
                const inTok = (resp.usage as any)?.inputTokens || 0;
                const totTok = resp.usage.totalTokens || 0;
                cumulativeUsage.completionTokens += outTok;
                cumulativeUsage.promptTokens += inTok;
                cumulativeUsage.totalTokens += totTok;
                creditSession?.addUsage({
                  inputTokens: inTok,
                  outputTokens: outTok,
                  totalTokens: totTok,
                  telemetryOnly: true,
                });
              }
            },
          });
          writer.write({
            type: 'data-progress',
            data: {
              type: 'progress',
              label: 'summary',
              status: 'complete',
              order: progressCounter++,
              message: 'Analysis Complete',
            } satisfies ProgressAnnotation,
          });

          writer.write({
            type: 'data-chatSummary',
            data: { summary, chatId: processedMessages.slice(-1)?.[0]?.id } as ContextAnnotation,
          });

          // Update context buffer
          logger.debug('Updating Context Buffer');
          writer.write({
            type: 'data-progress',
            data: {
              type: 'progress',
              label: 'context',
              status: 'in-progress',
              order: progressCounter++,
              message: 'Determining Files to Read',
            } satisfies ProgressAnnotation,
          });

          // Select context files
          console.log(`Messages count: ${processedMessages.length}`);
          filteredFiles = await selectContext({
            messages: [...processedMessages],
            env: cloudflareEnv,
            apiKeys,
            files: files ?? {},
            providerSettings,
            promptId,
            contextOptimization,
            summary,
            userId: auth.user.id,
            requestId,
            onFinish(resp) {
              if (resp.usage) {
                logger.debug('selectContext token usage', JSON.stringify(resp.usage));

                const outTok = (resp.usage as any)?.outputTokens || 0;
                const inTok = (resp.usage as any)?.inputTokens || 0;
                const totTok = resp.usage.totalTokens || 0;
                cumulativeUsage.completionTokens += outTok;
                cumulativeUsage.promptTokens += inTok;
                cumulativeUsage.totalTokens += totTok;
                creditSession?.addUsage({
                  inputTokens: inTok,
                  outputTokens: outTok,
                  totalTokens: totTok,
                  telemetryOnly: true,
                });
              }
            },
          });

          if (filteredFiles) {
            logger.debug(`files in context : ${JSON.stringify(Object.keys(filteredFiles))}`);
          }

          writer.write({
            type: 'data-codeContext',
            data: {
              files: Object.keys(filteredFiles).map((key) => {
                let path = key;

                if (path.startsWith(WORK_DIR)) {
                  path = path.replace(WORK_DIR, '');
                }

                return path;
              }),
            } as ContextAnnotation,
          });

          writer.write({
            type: 'data-progress',
            data: {
              type: 'progress',
              label: 'context',
              status: 'complete',
              order: progressCounter++,
              message: 'Code Files Selected',
            } satisfies ProgressAnnotation,
          });

          // logger.debug('Code Files Selected');
        }

        const mcpTools =
          mcpService && chatMode === 'build'
            ? mcpService.getToolsWithoutExecute({
                disabledServers: connectorEnabled?.browserUseCloud === true ? [] : ['browser-use-cloud'],
                disabledTools: Object.entries(body.toolEnabled ?? {})
                  .filter(([, enabled]) => !enabled)
                  .map(([toolName]) => toolName),
              })
            : {};

        const enabledPlugins = chatMode === 'build' ? (body.plugins ?? []) : [];

        const pluginTools = getPluginTools(
          enabledPlugins,
          Object.entries(body.toolEnabled ?? {})
            .filter(([, enabled]) => !enabled)
            .map(([toolName]) => toolName),
        );

        const browserUseToolNames = mcpService
          ? Object.keys(mcpTools).filter((toolName) => mcpService.getToolServerName(toolName) === 'browser-use-cloud')
          : [];

        const proseStepsInTurn = agentLoopEnabled
          ? countProseStepsInCurrentTurn(processedMessages, agentLoopEnabled)
          : 0;

        const lastEndedWithProse =
          agentLoopEnabled && didLastStepEndOnProse(processedMessages) && !agentProgress.pendingProjectCalls;

        const serverCompletion = evaluateCompletion(agentProgress, extractProjectInfo(files, processedMessages));
        const nudgeExceeded = lastEndedWithProse && proseStepsInTurn > MAX_NUDGES_PER_TURN;
        const forceStop = nudgeExceeded || stepBudgets.perRequestSteps <= 0;

        const activeNudgePrompt =
          lastEndedWithProse && !nudgeExceeded && agentProgress.status === 'pending' && !serverCompletion.complete
            ? buildCompletionNudgePrompt(serverCompletion.missing)
            : '';

        const latestByokModel =
          !managedMode && latestUserMessage ? extractPropertiesFromMessage(latestUserMessage).model : '';
        const thinkingEnabled = managedMode
          ? resolveDeepSeekThinkingType(cloudflareEnv, autoPilotDecision?.tier) === 'enabled'
          : isReasoningModel(latestByokModel);

        const {
          projectTools,
          agentTools,
          agentLoop,
          tools,
          prepareStep,
          initialToolChoiceKind,
          system: webResearchInstructions,
          hasTools,
        } = buildAgentChatRequestConfig({
          messages: processedMessages,
          chatMode,
          agentLoopEnabled,
          starterBuildActive: starterBuild.status !== 'inactive',
          agentLoopActive: agentProgress.status !== 'inactive',
          webSearchEnabled,
          files,
          maxSteps: stepBudgets.effectiveMaxAgentSteps,
          forceStop,
          tailPrompt: activeNudgePrompt || undefined,
          thinkingEnabled,
          mcpTools,
          pluginTools,
          browserUseToolNames,
        });

        logger.info(
          'Chat request mode',
          JSON.stringify({
            chatMode: chatMode ?? null,
            agentMode: agentMode ?? null,
            agentLoopEnabled,
            toolCount: Object.keys(tools).length,
            toolChoice: initialToolChoiceKind,
            thinkingEnabled,
            isContinuation: isAuthenticatedTurnContinuation,
            turnId: activeTurnId,
          }),
        );

        const pluginToolDescriptions = getPluginToolDescriptions(enabledPlugins);
        const recoveringAgent = agentProgress.status === 'pending' && !nudgeExceeded;

        const notifyRetry = (reason: 'tool-call' | 'provider') => {
          writer.write({
            type: 'data-progress',
            data: {
              type: 'progress',
              label: 'response',
              status: 'in-progress',
              order: progressCounter++,
              message:
                reason === 'tool-call'
                  ? 'The model missed a required tool call. Retrying the current step; completed work is preserved.'
                  : 'Provider response stalled. Retrying the current step; completed work is preserved.',
            } satisfies ProgressAnnotation,
          });
        };

        const recovery = createAgentStreamRecovery(notifyRetry);

        const mapStreamError = (error: unknown) =>
          toSafeStreamErrorMessage(recoveringAgent ? recovery.getError(error) : error);

        const options: Omit<StreamingOptions, 'messages'> = {
          supabaseConnection: supabase,
          system: webResearchInstructions,

          ...(hasTools ? { tools, ...(prepareStep ? { prepareStep } : {}) } : {}),
          ...(chatMode === 'build' ? { repairToolCall: repairProjectPatchCall } : {}),

          /*
           * isStepCount(undefined) can never be true, and supplying it replaces
           * v7's own default of isStepCount(1), so the step cap would be dead.
           */
          /*
           * Agent mode caps each HTTP call at PER_REQUEST_AGENT_STEPS (16), bounded
           * further by remaining global step, turn continuation, and token budgets.
           */
          stopWhen: isStepCount(Math.max(1, stepBudgets.perRequestSteps)),
          timeout: recoveringAgent ? { stepMs: 660_000, totalMs: 900_000 } : { chunkMs: 45_000 },
          ...(recoveringAgent
            ? {
                streamRetries: 0,
                onError: recovery.onError,
                onToolCallRetry: () => notifyRetry('tool-call'),
              }
            : chatMode === 'build' && hasTools
              ? {
                  streamRetries: 0,
                  onError: recovery.onError,
                }
              : {}),

          abortSignal: request.signal,
          telemetry: { functionId: 'bolt-chat' },
          onStepEnd: ({ toolCalls, finishReason }) => {
            if (finishReason !== 'error') {
              recovery.stepSucceeded();
            }

            toolCalls.forEach((toolCall) => {
              mcpService?.processToolCall(toolCall, writer);

              const toolName = toolCall.toolName;

              if (toolName in projectTools) {
                writer.write({
                  type: 'data-toolCall',
                  data: {
                    type: 'toolCall',
                    toolCallId: toolCall.toolCallId,
                    serverName: toolName.startsWith('web_') ? 'Web MCP' : 'Project MCP',
                    toolName,
                    toolDescription:
                      projectToolDefinitions[toolName as keyof typeof projectToolDefinitions].description,
                  } satisfies ToolCallAnnotation,
                });
              } else if (toolName in agentTools) {
                writer.write({
                  type: 'data-toolCall',
                  data: {
                    type: 'toolCall',
                    toolCallId: toolCall.toolCallId,
                    serverName: 'Agent',
                    toolName,
                    toolDescription: String(agentLoop.tools[toolName as keyof typeof agentLoop.tools].description),
                  } satisfies ToolCallAnnotation,
                });
              } else if (toolName in pluginToolDescriptions) {
                const pluginTool = pluginToolDescriptions[toolName];
                writer.write({
                  type: 'data-toolCall',
                  data: {
                    type: 'toolCall',
                    toolCallId: toolCall.toolCallId,
                    serverName: pluginTool.pluginId,
                    toolName,
                    toolDescription: pluginTool.description,
                  } satisfies ToolCallAnnotation,
                });
              }
            });
          },
          onEnd: async (endEvent) => {
            const {
              text: content,
              finishReason,
              usage,
              totalUsage,
              providerMetadata,
              steps,
              gatewayTarget,
            } = endEvent as typeof endEvent & {
              totalUsage?: unknown;
              providerMetadata?: unknown;
              steps?: Array<{ usage?: unknown; providerMetadata?: unknown }>;
              gatewayTarget?: { provider?: string; model?: string };
            };

            logger.debug('usage', JSON.stringify(usage));

            endRecordedGatewaySegments += 1;

            const extractedEndUsage = extractGatewayEndUsage({
              usage,
              totalUsage,
              providerMetadata,
              steps,
            });

            const outTok = extractedEndUsage.outputTokens ?? usage?.outputTokens ?? 0;
            const inTok = extractedEndUsage.inputTokens ?? usage?.inputTokens ?? 0;
            const totTok = extractedEndUsage.totalTokens ?? usage?.totalTokens ?? 0;

            if (usage || extractedEndUsage.totalTokens !== null || extractedEndUsage.inputTokens !== null) {
              cumulativeUsage.completionTokens += outTok;
              cumulativeUsage.promptTokens += inTok;
              cumulativeUsage.totalTokens += totTok;
              applyGatewayCacheMetadata({
                provider: gatewayTarget?.provider ?? continuationGatewayMeta.provider,
                model: gatewayTarget?.model ?? continuationGatewayMeta.model,
                cacheReadTokens: extractedEndUsage.cacheReadTokens,
                cacheMissTokens: extractedEndUsage.cacheMissTokens,
                inputTokens: inTok,
              });
              creditSession?.addUsage({
                ...(gatewayTarget?.provider ? { provider: gatewayTarget.provider } : {}),
                ...(gatewayTarget?.model ? { model: gatewayTarget.model } : {}),
                inputTokens: inTok,
                outputTokens: outTok,
                totalTokens: totTok,
                cacheReadTokens: extractedEndUsage.cacheReadTokens,
                cacheMissTokens: extractedEndUsage.cacheMissTokens,
              });
            }

            if (finishReason === 'error' || mainStreamErrored) {
              cleanupAbortListener();

              if (!finalizedTurnAccounting) {
                finalizedTurnAccounting = true;

                const abortedStream = Boolean(request.signal?.aborted && !mainStreamErrored);
                await creditSession?.finalizeOnStreamEnd(abortedStream, abortedStream ? 'aborted' : 'error');

                const terminalStatus = resolveChatTurnTerminalStatus({
                  finishReason: abortedStream ? 'aborted' : 'error',
                  aborted: abortedStream,
                  errored: !abortedStream,
                  cancelled: creditSession?.cancelled,
                });

                await recordTurnUsageAndContinuationAudit({
                  terminalStatus,
                  statusCode: abortedStream ? (creditSession?.cancelled ? 499 : 200) : 500,
                });
              }

              return;
            }

            const writeTerminalFooter = async (budgetExceeded: boolean) => {
              finalizedTurnAccounting = true;
              cleanupAbortListener();

              const streamAborted = Boolean(request.signal?.aborted);

              const postStreamMessages = buildPostStreamAgentMessages(
                processedMessages,
                steps as StreamEndStepLike[] | undefined,
                content,
              );

              const postProjectInfo = extractProjectInfo(
                files,
                postStreamMessages as Parameters<typeof extractProjectInfo>[1],
              );

              const postProgress = getAgentLoopProgress(
                postStreamMessages as Parameters<typeof getAgentLoopProgress>[0],
                agentLoopEnabled,
                {
                  maxSteps: stepBudgets.effectiveMaxAgentSteps,
                  projectInfo: postProjectInfo,
                },
              );

              const postCompletion = evaluateCompletion(postProgress, postProjectInfo);

              const postProseSteps = agentLoopEnabled
                ? countProseStepsInCurrentTurn(
                    postStreamMessages as Parameters<typeof countProseStepsInCurrentTurn>[0],
                    true,
                  )
                : 0;

              const terminalStatus = resolveChatTurnTerminalStatus({
                finishReason,
                budgetExceeded,
                aborted: streamAborted,
                errored: mainStreamErrored,
                agentLoopEnabled,
                completionMet: postProgress.status === 'ready' || postCompletion.complete,
                nudgesExhausted:
                  nudgeExceeded ||
                  forceStop ||
                  postProgress.status === 'limited' ||
                  (agentLoopEnabled && postProseSteps > MAX_NUDGES_PER_TURN),
                continuationCapReached:
                  stepBudgets.remainingGlobalSteps <= 0 ||
                  (claimedTurn ? claimedTurn.continuationCount >= turnLimits.maxContinuationsPerTurn : false),
              });

              const updatedTurn = await recordTurnUsageAndContinuationAudit({
                terminalStatus,
                statusCode: 200,
              });

              const settlement = await creditSession?.finalizeOnStreamEnd(
                streamAborted,
                mainStreamErrored ? 'error' : finishReason,
              );

              const resolvedTurnStatus = updatedTurn?.status ?? terminalStatus;

              if ((budgetExceeded || resolvedTurnStatus === 'budget_exceeded') && activeTurnId) {
                writer.write({
                  type: 'data-turn',
                  data: { turnId: activeTurnId, status: 'budget_exceeded' },
                  transient: true,
                });

                const budgetNoticeId = generateId();
                writer.write({ type: 'text-start', id: budgetNoticeId });
                writer.write({ type: 'text-delta', id: budgetNoticeId, delta: `\n\n${TURN_BUDGET_EXCEEDED_MESSAGE}` });
                writer.write({ type: 'text-end', id: budgetNoticeId });
              } else if (activeTurnId && (resolvedTurnStatus === 'completed' || resolvedTurnStatus === 'failed')) {
                writer.write({
                  type: 'data-turn',
                  data: { turnId: activeTurnId, status: resolvedTurnStatus },
                  transient: true,
                });
              }

              writer.write({
                type: 'data-usage',
                data: {
                  completionTokens: cumulativeUsage.completionTokens,
                  promptTokens: cumulativeUsage.promptTokens,
                  totalTokens: cumulativeUsage.totalTokens,
                  ...(activeTurnId ? { turnId: activeTurnId } : {}),
                  ...(autoPilotDecision
                    ? {
                        tier: autoPilotDecision.tier,
                        tierCredits: autoPilotDecision.tierCredits,
                        routingSource: autoPilotDecision.source,
                        planTier: autoPilotDecision.planTier,
                      }
                    : {}),
                  ...(settlement
                    ? {
                        creditsCharged: settlement.amountSettled,
                        remainingBalance: settlement.availableBalance,
                      }
                    : isAuthenticatedTurnContinuation
                      ? {
                          creditsCharged: 0,
                        }
                      : {}),
                },
              });
              writer.write({
                type: 'data-progress',
                data: {
                  type: 'progress',
                  label: 'response',
                  status: 'complete',
                  order: progressCounter++,
                  message: 'Response Generated',
                } satisfies ProgressAnnotation,
              });
              await new Promise((resolve) => setTimeout(resolve, 0));
            };

            if (finishReason !== 'length') {
              await writeTerminalFooter(false);
              return;
            }

            const { turnInputDelta, turnOutputDelta } = getTurnTokenDeltas();
            const turnTokensSoFar = totalTurnTokens + turnInputDelta + turnOutputDelta;

            if (turnTokensSoFar >= turnLimits.maxTokensPerTurn) {
              logger.info(
                `Turn token budget reached before length continuation (${turnTokensSoFar} >= ${turnLimits.maxTokensPerTurn}).`,
              );
              await writeTerminalFooter(true);

              return;
            }

            if (responseSegments >= MAX_RESPONSE_SEGMENTS) {
              const limitErr = new Error('Cannot continue message: Maximum segments reached');

              if (!finalizedTurnAccounting) {
                finalizedTurnAccounting = true;
                await recordTurnUsageAndContinuationAudit({ terminalStatus: 'failed', statusCode: 500 });
                await creditSession?.finalizeOnStreamEnd(false, 'length');
              }

              writer.write({ type: 'error', errorText: limitErr.message });

              return;
            }

            responseSegments += 1;

            const switchesLeft = MAX_RESPONSE_SEGMENTS - responseSegments;

            logger.info(`Reached max token limit (${MAX_TOKENS}): Continuing message (${switchesLeft} switches left)`);

            const lastUserMessage = processedMessages.filter((x) => x.role == 'user').slice(-1)[0];
            const { model, provider } = extractPropertiesFromMessage(lastUserMessage);
            processedMessages.push(createMessage({ id: generateId(), role: 'assistant', text: content }) as UIMessage);
            processedMessages.push(
              createMessage({
                id: generateId(),
                role: 'user',
                text: `[Model: ${model}]\n\n[Provider: ${provider}]\n\n${CONTINUE_PROMPT}`,
              }) as UIMessage,
            );

            try {
              const result = await streamText({
                messages: [...processedMessages],
                env: cloudflareEnv,
                options,
                apiKeys,
                files,
                providerSettings,
                promptId,
                contextOptimization,
                contextFiles: filteredFiles,
                chatMode,
                agentMode,
                designScheme,
                summary,
                messageSliceId,
                userId: auth.user.id,
                endpoint: '/api/chat',
                requestId,
                ...(autoPilotDecision
                  ? {
                      policyId: autoPilotDecision.policyId,
                      planTier: autoPilotDecision.planTier,
                      tier: autoPilotDecision.tier,
                      routingSource: autoPilotDecision.source,
                      skipRateLimit: true,
                    }
                  : {}),
                onGatewayUsage: (meta) => {
                  if (meta.status === 'error') {
                    mainStreamErrored = true;
                  } else if (meta.status === 'success') {
                    mainStreamErrored = false;
                  }

                  applyGatewayCacheMetadata(meta);

                  creditSession?.addUsage({
                    provider: meta.provider,
                    model: meta.model,
                    cacheReadTokens: meta.cacheReadTokens,
                    cacheMissTokens: meta.cacheMissTokens,
                    ...(meta.status !== 'success'
                      ? {
                          inputTokens: meta.inputTokens,
                          outputTokens: meta.outputTokens,
                          totalTokens: meta.totalTokens,
                        }
                      : {}),
                  });
                },
                onGatewayOutputChunk: (chunk) => {
                  sawGatewayOutputChunk = true;
                  creditSession?.recordStreamedOutputChunk(chunk);
                },

                /*
                 * Without this the continuation segment produces no activity, so a
                 * slow continuation trips the staleness timeout and triggers a
                 * spurious recovery attempt.
                 */
                onChunk: observeChunk,
              });

              writer.merge(
                toUIMessageStream({
                  stream: result.stream,
                  sendStart: false,
                  sendFinish: false,
                  onError: mapStreamError,
                }),
              );
            } catch (continuationError) {
              const msg = mapStreamError(continuationError);

              if (!finalizedTurnAccounting) {
                finalizedTurnAccounting = true;
                await creditSession?.finalizeOnStreamEnd(false, 'error');
                await recordTurnUsageAndContinuationAudit({ terminalStatus: 'failed', statusCode: 500 });
              }

              writer.write({ type: 'error', errorText: msg });
            }

            /*
             * The old code iterated result.fullStream here in parallel with the
             * merge above. In v7 fullStream is the same stream object, so the
             * second consumer starved the first. Chunk observation now happens
             * in onChunk, which fires as the merged consumer reads.
             */
            return;
          },
        };

        writer.write({
          type: 'data-progress',
          data: {
            type: 'progress',
            label: 'response',
            status: 'in-progress',
            order: progressCounter++,
            message: 'Generating Response',
          } satisfies ProgressAnnotation,
        });

        const result = await streamText({
          messages: [...processedMessages],
          env: cloudflareEnv,
          options,
          apiKeys,
          files,
          providerSettings,
          promptId,
          contextOptimization,
          contextFiles: filteredFiles,
          chatMode,
          agentMode,
          designScheme,
          summary,
          messageSliceId,
          onChunk: observeChunk,
          userId: auth.user.id,
          endpoint: '/api/chat',
          requestId,
          ...(autoPilotDecision
            ? {
                policyId: autoPilotDecision.policyId,
                planTier: autoPilotDecision.planTier,
                tier: autoPilotDecision.tier,
                routingSource: autoPilotDecision.source,
                skipRateLimit: true,
              }
            : {}),
          onGatewayUsage: (meta) => {
            if (meta.status === 'error') {
              mainStreamErrored = true;
            } else if (meta.status === 'success') {
              mainStreamErrored = false;
            }

            if (endRecordedGatewaySegments === 0) {
              applyGatewayCacheMetadata(meta);

              creditSession?.addUsage({
                provider: meta.provider,
                model: meta.model,
                cacheReadTokens: meta.cacheReadTokens,
                cacheMissTokens: meta.cacheMissTokens,
              });
            }
          },
          onGatewayOutputChunk: (chunk) => {
            sawGatewayOutputChunk = true;
            creditSession?.recordStreamedOutputChunk(chunk);
          },
        });

        writer.merge(
          toUIMessageStream({
            stream: result.stream,
            sendStart: false,
            sendFinish: true,

            /*
             * This is the hook that actually decides what the client sees. The
             * model's errors are turned into chunks by *this* `toUIMessageStream`,
             * and its own default is `() => 'An error occurred.'`. Passing the
             * mapper only to the outer `createUIMessageStream` (or to `streamText`)
             * left every failure showing the generic string.
             */
            onError: mapStreamError,
          }),
        );
      },

      /*
       * Staleness detection used to be torn down by the tail of the parallel
       * fullStream loop. With a single consumer, onEnd is the reliable signal
       * that every merged stream has drained.
       */
      onEnd: (endEvent?: { isAborted?: boolean; isCancelled?: boolean; finishReason?: string }) => {
        cleanupAbortListener();

        if (!finalizedTurnAccounting) {
          finalizedTurnAccounting = true;

          const streamAborted = Boolean(request.signal?.aborted || endEvent?.isAborted || endEvent?.isCancelled);

          const resolvedEndReason = mainStreamErrored
            ? 'error'
            : streamAborted
              ? 'aborted'
              : (endEvent?.finishReason ?? undefined);

          runInBackground(
            context,
            async () => {
              await creditSession?.finalizeOnStreamEnd(streamAborted, resolvedEndReason);

              const terminalStatus = resolveChatTurnTerminalStatus({
                finishReason: resolvedEndReason,
                aborted: streamAborted,
                errored: mainStreamErrored,
                cancelled: creditSession?.cancelled,
                agentLoopEnabled,
              });

              await recordTurnUsageAndContinuationAudit({
                terminalStatus,
                statusCode: creditSession?.cancelled ? (streamAborted ? 499 : 500) : streamAborted ? 499 : 200,
              });
            },
            'chat.onEnd',
          );
        }
      },
      onError: (error: any) => {
        cleanupAbortListener();

        const msg = toSafeStreamErrorMessage(error);

        const hadMainOutput = Boolean(
          creditSession && (creditSession.mainOutputTokens > 0 || creditSession.streamedOutputObserved),
        );

        let cancelRan = false;

        if (!finalizedTurnAccounting && creditSession) {
          const activeCreditSession = creditSession;
          finalizedTurnAccounting = true;
          cancelRan = true;

          const refundReason = hadMainOutput ? 'mid_stream_error' : 'pre_stream_error';

          runInBackground(
            context,
            async () => {
              await activeCreditSession.cancel(
                'Stream failed before completion',
                500,
                'stream_error',
                msg,
                refundReason,
              );

              await recordTurnUsageAndContinuationAudit({
                terminalStatus: 'failed',
                statusCode: 500,
              });
            },
            'chat.onError',
          );
        }

        if (
          cancelRan &&
          !hadMainOutput &&
          error instanceof ApiError &&
          (error.status === 429 || error.status === 504 || error.status >= 500) &&
          !msg.toLowerCase().includes('not charged')
        ) {
          return `${msg} You were not charged.`;
        }

        return msg;
      },
    });

    /*
     * createUIMessageStreamResponse sets the whole SSE header set, including
     * `x-vercel-ai-ui-message-stream: v1`, and pipes the chunk stream through
     * JsonToSseTransformStream. The v4 hand-rolled headers are gone; note that
     * `Text-Encoding: chunked` is meaningless on the Fetch API and was dropped.
     */
    return createUIMessageStreamResponse({
      stream: uiStream,
      keepAliveMs: 15_000,
    });
  } catch (error: unknown) {
    cleanupAbortListener();
    logger.error('Chat route error');

    const message = error instanceof Error ? error.message : String(error);

    let cancelRan = false;

    const wasAlreadyFinalized = finalizedTurnAccounting;

    if (creditSession && !finalizedTurnAccounting && !creditSession.settled && !creditSession.cancelled) {
      finalizedTurnAccounting = true;
      cancelRan = true;
      await creditSession.cancel(
        'Chat request failed before streaming completed',
        error instanceof ApiError ? error.status : 500,
        error instanceof ApiError ? error.code : 'chat_error',
        message,
        'request_error',
      );
    }

    if (activeTurn && !wasAlreadyFinalized) {
      finalizedTurnAccounting = true;
      await addChatTurnUsage({
        turnId: activeTurn.turnId,
        userId: auth.user.id,
        inputTokens: 0,
        outputTokens: 0,
        terminalStatus: 'failed',
        context,
      });
    }

    const errorProvider = managedMode ? PUBLIC_GATEWAY_PROVIDER_LABEL : 'unknown';

    if (
      cancelRan &&
      error instanceof ApiError &&
      (error.status === 429 || error.status === 504 || error.status >= 500) &&
      !error.message.toLowerCase().includes('not charged')
    ) {
      return toApiErrorResponse(
        new ApiError(`${error.message} You were not charged.`, {
          status: error.status,
          code: error.code,
          isRetryable: error.isRetryable,
          provider: error.provider ?? errorProvider,
          cause: error,
        }),
        errorProvider,
      );
    }

    if (message.includes('API key')) {
      return toApiErrorResponse(toMissingCredentialError(errorProvider, message));
    }

    return toApiErrorResponse(error, errorProvider);
  }
}
