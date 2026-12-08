import type { GatewayErrorCategory, NormalizedGatewayError } from './types';
import { ApiError, redactSensitiveText } from '~/lib/.server/api/errors';

export const PUBLIC_GATEWAY_PROVIDER_LABEL = 'ORIX AI';
export { redactSensitiveText };

function readErrorStatusCode(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }

  const candidate = error as { statusCode?: unknown; status?: unknown };

  if (typeof candidate.statusCode === 'number') {
    return candidate.statusCode;
  }

  if (typeof candidate.status === 'number') {
    return candidate.status;
  }

  return undefined;
}

function readErrorCode(error: unknown): string {
  if (typeof error !== 'object' || error === null) {
    return '';
  }

  const candidate = error as { code?: unknown; data?: { error?: { code?: unknown; type?: unknown } } };
  const nestedCode = candidate.data?.error?.code ?? candidate.data?.error?.type ?? candidate.code;

  return typeof nestedCode === 'string' ? nestedCode.toLowerCase() : '';
}

function readResponseBodyText(error: unknown): string {
  if (typeof error !== 'object' || error === null || !('responseBody' in error)) {
    return '';
  }

  const { responseBody } = error as { responseBody?: unknown };

  return typeof responseBody === 'string' ? responseBody.toLowerCase() : '';
}

export function normalizeGatewayError(error: unknown): NormalizedGatewayError {
  if (error instanceof ApiError) {
    const category: GatewayErrorCategory =
      error.code === 'client_closed_request'
        ? 'aborted'
        : error.status === 401
          ? 'authentication'
          : error.status === 429
            ? 'rate_limit'
            : error.status === 400 || error.status === 422
              ? 'invalid_request'
              : error.status === 504 || error.status === 408
                ? 'timeout'
                : 'provider_unavailable';

    return {
      category,
      statusCode: error.status,
      retryable: error.isRetryable,
      userMessage: error.message,
      safeReason: redactSensitiveText(error.message),
    };
  }

  const errorName = error instanceof Error ? error.name : '';
  const rawMessage =
    error instanceof Error
      ? error.message
      : typeof error === 'object' && error !== null
        ? typeof (error as { data?: { error?: { message?: unknown } } }).data?.error?.message === 'string'
          ? (error as { data: { error: { message: string } } }).data.error.message
          : typeof (error as { message?: unknown }).message === 'string'
            ? (error as { message: string }).message
            : String(error ?? 'Unknown error')
        : String(error ?? 'Unknown error');
  const message = rawMessage.toLowerCase();
  const statusCode = readErrorStatusCode(error);
  const code = readErrorCode(error);
  const responseBody = readResponseBodyText(error);
  const combined = `${message} ${code} ${responseBody}`;

  if (errorName === 'AbortError' || combined.includes('aborted by caller')) {
    return {
      category: 'aborted',
      statusCode: 499,
      retryable: false,
      userMessage: 'Request cancelled.',
      safeReason: 'Request aborted by client',
    };
  }

  if (
    errorName === 'TimeoutError' ||
    statusCode === 504 ||
    statusCode === 408 ||
    /timeout|timed\s*out|etimedout|deadline/.test(combined)
  ) {
    return {
      category: 'timeout',
      statusCode: 504,
      retryable: true,
      userMessage: 'ORIX AI timed out before responding. Please try again.',
      safeReason: 'Upstream provider timeout',
    };
  }

  if (
    /data_inspection_failed|content_policy|content_filter|inappropriate content|safety policy|moderation/.test(combined)
  ) {
    return {
      category: 'content_policy',
      statusCode: 400,
      retryable: false,
      userMessage: 'The request could not be completed due to safety or content policy restrictions.',
      safeReason: 'Upstream content policy rejection',
    };
  }

  if (
    errorName === 'AI_LoadAPIKeyError' ||
    statusCode === 401 ||
    /incorrect api key|invalid api key|invalid_api_key|authentication fails|unauthorized|missing api key/.test(
      combined,
    )
  ) {
    return {
      category: 'authentication',
      statusCode: 401,
      retryable: false,
      userMessage: 'ORIX AI service authentication failed. Please check server credentials or contact support.',
      safeReason: 'Upstream authentication failure',
    };
  }

  if (statusCode === 402 || /insufficient_quota|insufficient balance|insufficient_balance|quota exceeded/.test(combined)) {
    return {
      category: 'quota_exhausted',
      statusCode: 503,
      retryable: false,
      userMessage:
        'ORIX AI service capacity is currently unavailable due to an upstream provider balance limit. Please contact support or try again shortly.',
      safeReason: 'Upstream balance or quota exhausted',
    };
  }

  if (statusCode === 429 || /rate_limit|rate limit|too many requests/.test(combined)) {
    return {
      category: 'rate_limit',
      statusCode: 429,
      retryable: true,
      userMessage: 'ORIX AI is experiencing high demand. Please try again shortly.',
      safeReason: 'Upstream rate limit (429)',
    };
  }

  if (statusCode === 404 || /model_not_found|not_found_error|model not exist|does not exist/.test(combined)) {
    return {
      category: 'invalid_request',
      statusCode: 502,
      retryable: false,
      userMessage: 'ORIX AI configuration error. Please try again later.',
      safeReason: 'Upstream model not found (404)',
    };
  }

  if (statusCode === 400 || statusCode === 422 || /invalid_request|invalid format|bad request|token limit/.test(combined)) {
    return {
      category: 'invalid_request',
      statusCode: 400,
      retryable: false,
      userMessage: 'The AI request could not be processed. Please check your input and try again.',
      safeReason: 'Upstream invalid request (400/422)',
    };
  }

  if (statusCode === 403 || code === 'accessdenied') {
    return {
      category: 'authentication',
      statusCode: 403,
      retryable: false,
      userMessage: 'ORIX AI service access was denied. Please contact support.',
      safeReason: 'Upstream access denied (403)',
    };
  }

  if (
    errorName === 'AI_InvalidResponseDataError' ||
    errorName === 'AI_JSONParseError' ||
    /invalid json response|malformed|unexpected token|json parse/.test(combined)
  ) {
    return {
      category: 'malformed_response',
      statusCode: 502,
      retryable: false,
      userMessage: 'ORIX AI returned a malformed response. Please try again.',
      safeReason: 'Malformed upstream provider response',
    };
  }

  if (
    (typeof statusCode === 'number' && statusCode >= 500) ||
    /fetch failed|econnreset|econnrefused|enotfound|network|overloaded|service_unavailable|server_error|internal_server_error|internal error/.test(
      combined,
    )
  ) {
    return {
      category: 'provider_unavailable',
      statusCode: statusCode && statusCode >= 500 ? statusCode : 503,
      retryable: true,
      userMessage: 'ORIX AI is temporarily unavailable. Please try again.',
      safeReason: `Upstream provider unavailable (${statusCode ?? 'network'})`,
    };
  }

  return {
    category: 'unknown',
    statusCode: 502,
    retryable: false,
    userMessage: 'ORIX AI encountered an unexpected error. Please try again.',
    safeReason: redactSensitiveText(rawMessage).slice(0, 160),
  };
}

export function shouldAttemptFallback(normalized: NormalizedGatewayError): boolean {
  return (
    normalized.category === 'rate_limit' ||
    normalized.category === 'timeout' ||
    normalized.category === 'provider_unavailable'
  );
}

export function toSafeGatewayApiError(normalized: NormalizedGatewayError): ApiError {
  return new ApiError(normalized.userMessage, {
    status: normalized.statusCode,
    code: normalized.category,
    isRetryable: normalized.retryable,
    provider: PUBLIC_GATEWAY_PROVIDER_LABEL,
  });
}
