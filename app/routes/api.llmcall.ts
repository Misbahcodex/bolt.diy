import { generateText, type UIMessage } from 'ai';
import {
  consumePlanRateLimit,
  executeGatewayGenerate,
  getGatewayProviderOptions,
  isManagedAiMode,
  PUBLIC_GATEWAY_PROVIDER_LABEL,
} from '~/lib/.server/ai-gateway';
import { runInBackground } from '~/lib/.server/api/background';
import {
  ApiError,
  isTokenLimitFailure,
  toApiErrorResponse,
  toMissingCredentialError,
  toSafeTextStream,
  toTokenLimitError,
} from '~/lib/.server/api/errors';
import { validateByokProviderSettingsBaseUrls } from '~/lib/.server/api/proxy-helpers';
import { readJsonBody } from '~/lib/.server/api/read-body';
import { REQUEST_LIMITS, asProviderInfo, llmCallRequestSchema, parseBody } from '~/lib/.server/api/schemas';
import { withAuthenticatedApi, type AuthenticatedRouteArgs } from '~/lib/.server/auth/guard';
import { createCreditReservationSession, getUserPlanTier } from '~/lib/.server/billing';
import { MAX_TOKENS, PROVIDER_COMPLETION_LIMITS, isReasoningModel } from '~/lib/.server/llm/constants';
import { toLlmCallResponse } from '~/lib/.server/llm/llmcall-response';
import { streamText } from '~/lib/.server/llm/stream-text';
import { getApiKeysFromCookie, getProviderSettingsFromCookie } from '~/lib/api/cookies';
import { LLMManager } from '~/lib/modules/llm/manager';
import type { ModelInfo } from '~/lib/modules/llm/types';
import { createMessage } from '~/lib/persistence/messageMigration';
import type { IProviderSetting } from '~/types/model';
import { PROVIDER_LIST } from '~/utils/constants';
import { createScopedLogger } from '~/utils/logger';

export const action = withAuthenticatedApi(llmCallAction, {
  allowedMethods: ['POST'],
});

async function getModelList(options: {
  apiKeys?: Record<string, string>;
  providerSettings?: Record<string, IProviderSetting>;
  serverEnv?: Record<string, string>;
}) {
  const llmManager = LLMManager.getInstance(import.meta.env);
  return llmManager.updateModelList(options);
}

const logger = createScopedLogger('api.llmcall');

function getCompletionTokenLimit(modelDetails: ModelInfo): number {
  // 1. If model specifies completion tokens, use that
  if (modelDetails.maxCompletionTokens && modelDetails.maxCompletionTokens > 0) {
    return modelDetails.maxCompletionTokens;
  }

  // 2. Use provider-specific default
  const providerDefault = PROVIDER_COMPLETION_LIMITS[modelDetails.provider];

  if (providerDefault) {
    return providerDefault;
  }

  // 3. Final fallback to MAX_TOKENS, but cap at reasonable limit for safety
  return Math.min(MAX_TOKENS, 16384);
}

function validateTokenLimits(modelDetails: ModelInfo, requestedTokens: number): { valid: boolean; error?: string } {
  const modelMaxTokens = modelDetails.maxTokenAllowed || 128000;
  const maxCompletionTokens = getCompletionTokenLimit(modelDetails);

  // Check against model's context window
  if (requestedTokens > modelMaxTokens) {
    return {
      valid: false,
      error: `Requested tokens (${requestedTokens}) exceed model's context window (${modelMaxTokens}). Please reduce your request size.`,
    };
  }

  // Check against completion token limits
  if (requestedTokens > maxCompletionTokens) {
    return {
      valid: false,
      error: `Requested tokens (${requestedTokens}) exceed model's completion limit (${maxCompletionTokens}). Consider using a model with higher token limits.`,
    };
  }

  return { valid: true };
}

async function llmCallAction({ auth, context, request }: AuthenticatedRouteArgs) {
  /*
   * Bounded read + schema check before any provider call. The previous
   * `request.json<T>()` was a compile-time assertion only: `message` and
   * `system` were unbounded strings and `provider` was destructured before any
   * validation, so `{ provider: {} }` threw a TypeError on `.name` deep inside
   * the handler and surfaced as a 500.
   */
  let body;

  try {
    const rawBody = await readJsonBody(request, { maxBytes: REQUEST_LIMITS.MAX_LLMCALL_BODY_BYTES });

    body = parseBody(llmCallRequestSchema, rawBody, 'llmcall');
  } catch (error) {
    return toApiErrorResponse(error);
  }

  const cloudflareEnv = (context as unknown as { cloudflare?: { env?: Env } })?.cloudflare?.env;
  const managedMode = isManagedAiMode(cloudflareEnv);
  const { system, message, streamOutput } = body;
  const requestId = crypto.randomUUID();
  const idempotencyKey = request.headers.get('X-Idempotency-Key')?.trim() || `llmcall:${auth.user.id}:${requestId}`;

  if (managedMode) {
    let planTier: Awaited<ReturnType<typeof getUserPlanTier>>;
    let creditSession: Awaited<ReturnType<typeof createCreditReservationSession>> | null = null;
    let streamReturned = false;

    try {
      planTier = await getUserPlanTier(auth.user.id, context);
      await consumePlanRateLimit(auth.user.id, '/api/llmcall', cloudflareEnv, planTier);
      creditSession = await createCreditReservationSession({
        userId: auth.user.id,
        endpoint: '/api/llmcall',
        provider: PUBLIC_GATEWAY_PROVIDER_LABEL,
        model: 'managed-auto',
        estimatedPromptChars: `${system ?? ''}${message}`.length,
        planTier,
        idempotencyKey,
        request,
        context,
      });
    } catch (error) {
      return toApiErrorResponse(error, PUBLIC_GATEWAY_PROVIDER_LABEL);
    }

    const activeCreditSession = creditSession;

    request.signal?.addEventListener(
      'abort',
      () => {
        runInBackground(context, activeCreditSession.finalizeOnStreamEnd(true, 'aborted'), 'llmcall.abort');
      },
      { once: true },
    );

    try {
      if (streamOutput) {
        const result = await streamText({
          options: {
            system,
            maxRetries: 0,
            abortSignal: request.signal,
          },
          messages: [createMessage({ role: 'user', text: `${message}` }) as unknown as Omit<UIMessage, 'id'>],
          env: cloudflareEnv,
          userId: auth.user.id,
          endpoint: '/api/llmcall',
          planTier,
          requestId,
          skipRateLimit: true,
          onGatewayUsage: (meta) => {
            activeCreditSession.addUsage(meta);

            const endReason = meta.status === 'error' ? 'error' : meta.status === 'aborted' ? 'aborted' : 'stop';
            runInBackground(
              context,
              activeCreditSession.finalizeOnStreamEnd(meta.status === 'aborted', endReason),
              'llmcall.usage',
            );
          },
        });

        streamReturned = true;

        return new Response(toSafeTextStream(result.textStream), {
          status: 200,
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
          },
        });
      }

      const generated = await executeGatewayGenerate({
        userId: auth.user.id,
        endpoint: '/api/llmcall',
        planTier,
        requestId,
        serverEnv: cloudflareEnv,
        abortSignal: request.signal,
        skipRateLimit: true,
        onUsage: (meta) => {
          creditSession?.addUsage(meta);
        },
        createAttempt: ({ model: gatewayModel, target, abortSignal }) => {
          const providerOptions = getGatewayProviderOptions(target, cloudflareEnv);
          return generateText({
            system,
            messages: [
              {
                role: 'user' as const,
                content: `${message}`,
              },
            ],
            model: gatewayModel,
            maxOutputTokens: Math.min(target.maxOutputTokens, MAX_TOKENS),
            maxRetries: 0,
            temperature: isReasoningModel(target.modelId) ? 1 : 0,
            toolChoice: 'none' as const,
            ...(providerOptions ? { providerOptions } : {}),
            abortSignal,
          });
        },
      });

      await creditSession.settle(200);

      return new Response(JSON.stringify(toLlmCallResponse(generated.result)), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
        },
      });
    } catch (error: unknown) {
      await creditSession?.cancel(
        streamOutput ? 'LLM call stream failed' : 'LLM call generation failed',
        error instanceof ApiError ? error.status : 500,
        'llmcall_error',
        error instanceof Error ? error.message : String(error),
        'request_error',
      );

      if (isTokenLimitFailure(error)) {
        return toApiErrorResponse(toTokenLimitError(PUBLIC_GATEWAY_PROVIDER_LABEL));
      }

      return toApiErrorResponse(error, PUBLIC_GATEWAY_PROVIDER_LABEL);
    } finally {
      if (!streamReturned && creditSession && !creditSession.settled && !creditSession.cancelled) {
        await creditSession.cancel(
          'LLM call exited before completion',
          500,
          'llmcall_aborted',
          undefined,
          'request_error',
        );
      }
    }
  }

  if (!body.model || !body.provider) {
    return toApiErrorResponse(
      new ApiError('Model and provider are required when BYOK mode is enabled.', {
        status: 400,
        code: 'invalid_request',
        isRetryable: false,
      }),
    );
  }

  const { model } = body;
  const provider = asProviderInfo(body.provider);
  const { name: providerName } = provider;

  const cookieHeader = request.headers.get('Cookie');
  const apiKeys = getApiKeysFromCookie(cookieHeader);
  const providerSettings = getProviderSettingsFromCookie(cookieHeader);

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

  if (streamOutput) {
    try {
      const result = await streamText({
        options: {
          system,
        },
        messages: [
          /*
           * Cast: createMessage returns the SDK-independent AnyMessage so the
           * migration module survives the version bump, but the object it
           * builds is a valid UIMessage.
           */
          createMessage({ role: 'user', text: `${message}` }) as unknown as Omit<UIMessage, 'id'>,
        ],
        env: context.cloudflare?.env as any,
        apiKeys,
        providerSettings,
        model,
        provider: providerName,
      });

      return new Response(toSafeTextStream(result.textStream), {
        status: 200,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
        },
      });
    } catch (error: unknown) {
      if (isTokenLimitFailure(error)) {
        return toApiErrorResponse(toTokenLimitError(providerName));
      }

      if (error instanceof Error && error.message?.includes('API key')) {
        return toApiErrorResponse(toMissingCredentialError(providerName, error.message));
      }

      return toApiErrorResponse(error, providerName);
    }
  } else {
    try {
      const models = await getModelList({ apiKeys, providerSettings, serverEnv: context.cloudflare?.env as any });
      const modelDetails = models.find((m: ModelInfo) => m.name === model);

      if (!modelDetails) {
        throw new ApiError(`Model "${model}" is not available for this provider.`, {
          status: 400,
          code: 'unknown_model',
          isRetryable: false,
          provider: providerName,
        });
      }

      const dynamicMaxTokens = modelDetails ? getCompletionTokenLimit(modelDetails) : Math.min(MAX_TOKENS, 16384);

      // Validate token limits before making API request
      const validation = validateTokenLimits(modelDetails, dynamicMaxTokens);

      if (!validation.valid) {
        throw new ApiError(validation.error!, {
          status: 400,
          code: 'token_limit_exceeded',
          isRetryable: false,
          provider: providerName,
        });
      }

      const providerInfo = PROVIDER_LIST.find((p) => p.name === provider.name);

      if (!providerInfo) {
        throw new ApiError(`Provider "${provider.name}" is not a supported provider.`, {
          status: 400,
          code: 'unknown_provider',
          isRetryable: false,
          provider: providerName,
        });
      }

      logger.info(`Generating response Provider: ${provider.name}, Model: ${modelDetails.name}`);

      // DEBUG: Log reasoning model detection
      const isReasoning = isReasoningModel(modelDetails.name);
      logger.info(`DEBUG: Model "${modelDetails.name}" detected as reasoning model: ${isReasoning}`);

      /*
       * v5 folded maxTokens and maxCompletionTokens into maxOutputTokens. The old
       * keys are no longer read, so keeping them meant no output cap at all.
       */
      const tokenParams = { maxOutputTokens: dynamicMaxTokens };

      // Filter out unsupported parameters for reasoning models
      const baseParams = {
        system,
        messages: [
          {
            role: 'user' as const,
            content: `${message}`,
          },
        ],
        model: providerInfo.getModelInstance({
          model: modelDetails.name,
          serverEnv: context.cloudflare?.env as any,
          apiKeys,
          providerSettings,
        }),
        ...tokenParams,
        toolChoice: 'none' as const,
      };

      // For reasoning models, set temperature to 1 (required by OpenAI API)
      const finalParams = isReasoning
        ? { ...baseParams, temperature: 1 } // Set to 1 for reasoning models (only supported value)
        : { ...baseParams, temperature: 0 };

      // DEBUG: Log final parameters
      logger.info(
        `DEBUG: Final params for model "${modelDetails.name}":`,
        JSON.stringify(
          {
            isReasoning,
            hasTemperature: 'temperature' in finalParams,
            hasMaxOutputTokens: 'maxOutputTokens' in finalParams,
            paramKeys: Object.keys(finalParams).filter((key) => !['model', 'messages', 'system'].includes(key)),
            tokenParams,
            finalParams: Object.fromEntries(
              Object.entries(finalParams).filter(([key]) => !['model', 'messages', 'system'].includes(key)),
            ),
          },
          null,
          2,
        ),
      );

      const result = await generateText(finalParams);
      logger.info(`Generated response`);

      return new Response(JSON.stringify(toLlmCallResponse(result)), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
        },
      });
    } catch (error: unknown) {
      /*
       * Token-limit failures are the user's call to make, not a server fault, so
       * they get an actionable 400 rather than falling through to a 500 whose
       * message says only "An unexpected error occurred".
       */
      if (isTokenLimitFailure(error)) {
        return toApiErrorResponse(toTokenLimitError(providerName));
      }

      if (error instanceof Error && error.message.includes('API key')) {
        return toApiErrorResponse(toMissingCredentialError(providerName, error.message));
      }

      return toApiErrorResponse(error, providerName);
    }
  }
}
