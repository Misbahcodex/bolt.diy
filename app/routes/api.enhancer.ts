import type { UIMessage } from 'ai';
import {
  consumeEnhancerDailyLimit,
  consumePlanRateLimit,
  isManagedAiMode,
  PUBLIC_GATEWAY_PROVIDER_LABEL,
} from '~/lib/.server/ai-gateway';
import { runInBackground } from '~/lib/.server/api/background';
import { ApiError, toApiErrorResponse, toMissingCredentialError } from '~/lib/.server/api/errors';
import { validateByokProviderSettingsBaseUrls } from '~/lib/.server/api/proxy-helpers';
import { readJsonBody } from '~/lib/.server/api/read-body';
import { REQUEST_LIMITS, enhancerRequestSchema, parseBody } from '~/lib/.server/api/schemas';
import { withAuthenticatedApi, type AuthenticatedRouteArgs } from '~/lib/.server/auth/guard';
import { ensurePositiveCreditBalanceReadOnly, getUserPlanTier, recordAiAuditLog } from '~/lib/.server/billing';
import { streamText } from '~/lib/.server/llm/stream-text';
import { getApiKeysFromCookie, getProviderSettingsFromCookie } from '~/lib/api/cookies';
import { createMessage } from '~/lib/persistence/messageMigration';
import { stripIndents } from '~/utils/stripIndent';

export const action = withAuthenticatedApi(enhancerAction, {
  allowedMethods: ['POST'],
});

async function enhancerAction({ auth, context, request }: AuthenticatedRouteArgs) {
  /*
   * `provider` used to be destructured from an unvalidated body, so `{ provider: {} }`
   * threw a TypeError reading `.name` and surfaced as a 500. Validated up front now.
   */
  let body;

  try {
    const rawBody = await readJsonBody(request, { maxBytes: REQUEST_LIMITS.MAX_LLMCALL_BODY_BYTES });

    body = parseBody(enhancerRequestSchema, rawBody, 'enhancer');
  } catch (error) {
    return toApiErrorResponse(error);
  }

  const cloudflareEnv = (context as unknown as { cloudflare?: { env?: Env } })?.cloudflare?.env;
  const managedMode = isManagedAiMode(cloudflareEnv);
  const { message, model } = body;

  const providerName = managedMode ? PUBLIC_GATEWAY_PROVIDER_LABEL : (body.provider?.name ?? '');

  if (!managedMode && (!model || !providerName)) {
    return toApiErrorResponse(
      new ApiError('Model and provider are required when BYOK mode is enabled.', {
        status: 400,
        code: 'invalid_request',
        isRetryable: false,
      }),
    );
  }

  const cookieHeader = request.headers.get('Cookie');
  const apiKeys = managedMode ? {} : getApiKeysFromCookie(cookieHeader);
  const providerSettings = managedMode ? {} : getProviderSettingsFromCookie(cookieHeader);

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

  const requestId = crypto.randomUUID();
  const requestStartedAt = Date.now();

  try {
    let planTier: Awaited<ReturnType<typeof getUserPlanTier>> | undefined;

    if (managedMode) {
      planTier = await getUserPlanTier(auth.user.id, context);
      await ensurePositiveCreditBalanceReadOnly({ userId: auth.user.id, context });
      await consumePlanRateLimit(auth.user.id, '/api/enhancer', cloudflareEnv, planTier);
      await consumeEnhancerDailyLimit({
        userId: auth.user.id,
        planTier,
        serverEnv: cloudflareEnv,
        context,
      });
    }

    const userPromptContent = stripIndents`
            You are a professional prompt engineer specializing in crafting precise, effective prompts.
            Your task is to enhance prompts by making them more specific, actionable, and effective.

            I want you to improve the user prompt that is wrapped in \`<original_prompt>\` tags.

            For valid prompts:
            - Make instructions explicit and unambiguous
            - Add relevant context and constraints
            - Remove redundant information
            - Maintain the core intent
            - Ensure the prompt is self-contained
            - Use professional language

            For invalid or unclear prompts:
            - Respond with clear, professional guidance
            - Keep responses concise and actionable
            - Maintain a helpful, constructive tone
            - Focus on what the user should provide
            - Use a standard template for consistency

            IMPORTANT: Your response must ONLY contain the enhanced prompt text.
            Do not include any explanations, metadata, or wrapper tags.

            <original_prompt>
              ${message}
            </original_prompt>
          `;

    const result = await streamText({
      messages: [
        createMessage({
          role: 'user',
          text: managedMode
            ? userPromptContent
            : `[Model: ${model}]\n\n[Provider: ${providerName}]\n\n${userPromptContent}`,
        }) as unknown as Omit<UIMessage, 'id'>,
      ],
      env: cloudflareEnv,
      apiKeys,
      providerSettings,
      userId: auth.user.id,
      endpoint: '/api/enhancer',
      ...(planTier ? { planTier } : {}),
      requestId,
      ...(managedMode
        ? {
            skipRateLimit: true,
            onGatewayUsage: (meta) => {
              const inputTokens = Math.max(0, Number(meta.inputTokens ?? 0) || 0);
              const outputTokens = Math.max(0, Number(meta.outputTokens ?? 0) || 0);
              const totalTokens = Math.max(0, Number(meta.totalTokens ?? inputTokens + outputTokens) || 0);

              const cacheHitTokens =
                typeof meta.cacheReadTokens === 'number' && Number.isFinite(meta.cacheReadTokens)
                  ? Math.min(inputTokens, Math.max(0, Math.round(meta.cacheReadTokens)))
                  : 0;
              const cacheMissTokens =
                typeof meta.cacheMissTokens === 'number' && Number.isFinite(meta.cacheMissTokens)
                  ? Math.max(0, Math.round(meta.cacheMissTokens))
                  : Math.max(0, inputTokens - cacheHitTokens);

              runInBackground(
                context,
                recordAiAuditLog({
                  userId: auth.user.id,
                  endpoint: '/api/enhancer',
                  provider: meta.provider,
                  model: meta.model,
                  promptTokens: inputTokens,
                  completionTokens: outputTokens,
                  totalTokens,
                  cacheHitTokens,
                  cacheMissTokens,
                  creditsCharged: 0,
                  durationMs: Date.now() - requestStartedAt,
                  statusCode: meta.status === 'error' ? 500 : meta.status === 'aborted' ? 499 : 200,
                  errorCode: meta.status === 'success' ? null : meta.status,
                  request,
                  context,
                }),
                'enhancer.audit',
              );
            },
          }
        : {}),
      options: {
        abortSignal: request.signal,
        system:
          'You are a senior software principal architect, you should help the user analyse the user query and enrich it with the necessary context and constraints to make it more specific, actionable, and effective. You should also ensure that the prompt is self-contained and uses professional language. Your response should ONLY contain the enhanced prompt text. Do not include any explanations, metadata, or wrapper tags.',
      },
    });

    // Encode string text stream chunks to Uint8Array bytes for Node/Web Response compatibility
    const byteStream = result.textStream.pipeThrough(new TextEncoderStream());

    return new Response(byteStream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream',
        Connection: 'keep-alive',
        'Cache-Control': 'no-cache',
      },
    });
  } catch (error: unknown) {
    if (error instanceof Error && error.message?.includes('API key')) {
      return toApiErrorResponse(toMissingCredentialError(providerName, error.message));
    }

    return toApiErrorResponse(error, providerName);
  }
}
