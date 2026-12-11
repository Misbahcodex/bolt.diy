import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';

export interface SecurityRateLimitResult {
  allowed: boolean;
  resetTime?: number;
  unavailable?: boolean;
}

export interface SecurityRateLimiter {
  consume(key: string, limit: number, windowMs: number): Promise<SecurityRateLimitResult> | SecurityRateLimitResult;
  reset?(): void;
}

// Rate limiting store (in-memory fallback; inject Cloudflare KV / Durable Object / Redis via setSecurityRateLimiter)
class InMemorySecurityRateLimiter implements SecurityRateLimiter {
  private readonly _store = new Map<string, { count: number; resetTime: number }>();

  consume(key: string, limit: number, windowMs: number): SecurityRateLimitResult {
    const now = Date.now();

    // Clean up old entries periodically to avoid O(N) cost on every single request
    if (this._store.size > 200) {
      for (const [storedKey, data] of this._store.entries()) {
        if (data.resetTime < now) {
          this._store.delete(storedKey);
        }
      }
    }

    const existing = this._store.get(key);
    const rateLimitData = existing && existing.resetTime > now ? existing : { count: 0, resetTime: now + windowMs };

    if (rateLimitData.count >= limit) {
      return { allowed: false, resetTime: rateLimitData.resetTime };
    }

    rateLimitData.count++;
    this._store.set(key, rateLimitData);

    return { allowed: true };
  }

  reset(): void {
    this._store.clear();
  }
}

const defaultSecurityRateLimiter = new InMemorySecurityRateLimiter();

let activeSecurityRateLimiter: SecurityRateLimiter = defaultSecurityRateLimiter;
let hasCustomSecurityRateLimiter = false;

/**
 * Configure a shared/distributed rate limiter (for example Postgres, Cloudflare KV, or test mock)
 * so per-IP/per-endpoint limits hold across multiple Workers isolates or server instances.
 */
export function setSecurityRateLimiter(limiter: SecurityRateLimiter): void {
  activeSecurityRateLimiter = limiter;
  hasCustomSecurityRateLimiter = true;
}

export function hasInjectedSecurityRateLimiter(): boolean {
  return hasCustomSecurityRateLimiter;
}

export function resetSecurityRateLimiterForTesting(): void {
  defaultSecurityRateLimiter.reset();
  activeSecurityRateLimiter = defaultSecurityRateLimiter;
  hasCustomSecurityRateLimiter = false;
}

// Rate limit configuration
const RATE_LIMITS: Record<string, { windowMs: number; maxRequests: number }> = {
  // LLM streaming and call APIs (most restrictive)
  '/api/chat': { windowMs: 60 * 1000, maxRequests: 60 }, // 60 requests per minute
  '/api/llmcall': { windowMs: 60 * 1000, maxRequests: 30 }, // 30 requests per minute
  '/api/enhancer': { windowMs: 60 * 1000, maxRequests: 30 }, // 30 requests per minute

  // GitHub API endpoints
  '/api/github-*': { windowMs: 60 * 1000, maxRequests: 30 }, // 30 requests per minute

  // Netlify API endpoints
  '/api/netlify-*': { windowMs: 60 * 1000, maxRequests: 20 }, // 20 requests per minute

  // General API endpoints fallback
  '/api/*': { windowMs: 15 * 60 * 1000, maxRequests: 100 }, // 100 requests per 15 minutes
};

function resolveRateLimitInput(
  request: Request,
  endpoint: string,
  context?: unknown,
):
  | { skip: true }
  | { unavailable: true }
  | { skip?: false; unavailable?: false; key: string; maxRequests: number; windowMs: number } {
  // Health checks must always remain reachable for uptime probes without IP/rate-limit dependencies.
  if (endpoint === '/api/health') {
    return { skip: true };
  }

  const clientIP = getTrustedClientIP(request, context);

  if (!clientIP) {
    return { unavailable: true };
  }

  const key = `${clientIP}:${endpoint}`;

  // Find matching rate limit rule: exact match first, then specific prefix, then generic wildcard
  const entries = Object.entries(RATE_LIMITS);

  const rule =
    entries.find(([pattern]) => pattern === endpoint) ||
    entries.find(([pattern]) => {
      if (pattern.endsWith('*') && !pattern.endsWith('/*')) {
        const basePattern = pattern.slice(0, -1);
        return endpoint.startsWith(basePattern);
      }

      return false;
    }) ||
    entries.find(([pattern]) => {
      if (pattern.endsWith('/*')) {
        const basePattern = pattern.slice(0, -2);
        return endpoint.startsWith(basePattern);
      }

      return false;
    });

  if (!rule) {
    return { skip: true };
  }

  const [, config] = rule;

  return { key, maxRequests: config.maxRequests, windowMs: config.windowMs };
}

/**
 * Synchronous in-memory rate limiting check
 */
export function checkRateLimit(request: Request, endpoint: string, context?: unknown): SecurityRateLimitResult {
  const resolved = resolveRateLimitInput(request, endpoint, context);

  if ('unavailable' in resolved && resolved.unavailable) {
    return { allowed: false, unavailable: true };
  }

  if ('skip' in resolved && resolved.skip) {
    return { allowed: true };
  }

  return defaultSecurityRateLimiter.consume(resolved.key, resolved.maxRequests, resolved.windowMs);
}

/**
 * Pluggable async rate limiting helper backed by activeSecurityRateLimiter so custom-quota
 * API routes (such as /api/bug-report and /api/web-search) share distributed adapters.
 */
export async function consumeSecurityRateLimit(params: {
  key: string;
  limit: number;
  windowMs: number;
}): Promise<SecurityRateLimitResult> {
  return await activeSecurityRateLimiter.consume(params.key, params.limit, params.windowMs);
}

/**
 * Pluggable async rate limiting check used by withSecurity so distributed stores work across isolates
 */
export async function checkRateLimitAsync(
  request: Request,
  endpoint: string,
  context?: unknown,
): Promise<SecurityRateLimitResult> {
  const resolved = resolveRateLimitInput(request, endpoint, context);

  if ('unavailable' in resolved && resolved.unavailable) {
    return { allowed: false, unavailable: true };
  }

  if ('skip' in resolved && resolved.skip) {
    return { allowed: true };
  }

  return await activeSecurityRateLimiter.consume(resolved.key, resolved.maxRequests, resolved.windowMs);
}

export function isExplicitDevOrTestMode(context?: unknown): boolean {
  const cfEnv = (context as { cloudflare?: { env?: Record<string, unknown> } } | undefined)?.cloudflare?.env;
  const cfNodeEnv = cfEnv && typeof cfEnv.NODE_ENV === 'string' ? cfEnv.NODE_ENV : undefined;
  const procNodeEnv = typeof process !== 'undefined' ? process.env?.NODE_ENV : undefined;
  const nodeEnv = cfNodeEnv ?? procNodeEnv;

  if (nodeEnv === 'production') {
    return false;
  }

  if (nodeEnv === 'development' || nodeEnv === 'test') {
    return true;
  }

  return Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV);
}

/**
 * Get client IP address from request.
 * On Cloudflare Workers: trusts only `cf-connecting-ip` (never `x-forwarded-for`).
 * In explicit local dev/test mode (`NODE_ENV !== 'production'`): falls back to `127.0.0.1`
 * when no proxy header is present so local development never returns 503.
 */
export function getTrustedClientIP(request: Request, context?: unknown): string | undefined {
  const runtimeContext = context as
    | { clientAddress?: string; cloudflare?: { env?: Record<string, unknown>; ctx?: { waitUntil?: unknown } } }
    | undefined;

  const adapterClientAddress = runtimeContext?.clientAddress;

  if (adapterClientAddress) {
    return normalizeIpAddress(adapterClientAddress);
  }

  const cloudflare = runtimeContext?.cloudflare;

  if (cloudflare?.ctx && typeof cloudflare.ctx.waitUntil === 'function') {
    const cfConnectingIp = normalizeIpAddress(request.headers.get('cf-connecting-ip'));

    if (cfConnectingIp) {
      return cfConnectingIp;
    }

    return isExplicitDevOrTestMode(context) ? '127.0.0.1' : undefined;
  }

  /*
   * Only trust this header when an operator has configured a reverse proxy to
   * overwrite it and blocked direct access to the application origin.
   */
  if (process.env.BUG_REPORT_TRUSTED_IP_HEADER === 'x-real-ip') {
    return normalizeIpAddress(request.headers.get('x-real-ip'));
  }

  return isExplicitDevOrTestMode(context) ? '127.0.0.1' : undefined;
}

function normalizeIpAddress(value: string | null): string | undefined {
  const address = value?.trim();

  if (!address || address.includes(',')) {
    return undefined;
  }

  const ipv4 = address.split('.');

  if (ipv4.length === 4 && ipv4.every((part) => /^\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255)) {
    return address;
  }

  try {
    return new URL(`http://[${address}]/`).hostname.slice(1, -1);
  } catch {
    return undefined;
  }
}

/**
 * Security headers middleware
 */
const CORS_METHODS = 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS';
const CORS_HEADERS = 'Content-Type, Authorization, X-Requested-With';

export function createSecurityHeaders(request?: Request) {
  const allowedOrigin = request ? getAllowedOrigin(request) : undefined;

  return {
    // Prevent clickjacking
    'X-Frame-Options': 'DENY',

    // Prevent MIME type sniffing
    'X-Content-Type-Options': 'nosniff',

    // Enable XSS protection
    'X-XSS-Protection': '1; mode=block',

    // Content Security Policy - restrict to same origin and trusted sources
    'Content-Security-Policy': [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' 'unsafe-eval'", // Allow inline scripts for React
      "style-src 'self' 'unsafe-inline'", // Allow inline styles
      "img-src 'self' data: https: blob:", // Allow images from same origin, data URLs, and HTTPS
      "font-src 'self' data:", // Allow fonts from same origin and data URLs
      "connect-src 'self' https://api.github.com https://api.netlify.com", // Allow connections to GitHub and Netlify APIs
      "frame-src 'none'", // Prevent iframe embedding
      "object-src 'none'", // Prevent object embedding
      "base-uri 'self'",
      "form-action 'self'",
    ].join('; '),

    // Referrer Policy
    'Referrer-Policy': 'strict-origin-when-cross-origin',

    // Permissions Policy (formerly Feature Policy)
    'Permissions-Policy': ['camera=()', 'microphone=()', 'geolocation=()', 'payment=()'].join(', '),

    ...(request?.headers.has('origin') ? { Vary: 'Origin' } : {}),
    ...(allowedOrigin
      ? {
          'Access-Control-Allow-Origin': allowedOrigin,
          'Access-Control-Allow-Credentials': 'true',
          'Access-Control-Allow-Methods': CORS_METHODS,
          'Access-Control-Allow-Headers': CORS_HEADERS,
          'Access-Control-Expose-Headers': 'Retry-After, X-RateLimit-Reset',
          'Access-Control-Max-Age': '600',
        }
      : {}),

    // HSTS (HTTP Strict Transport Security) - only in production
    ...(process.env.NODE_ENV === 'production'
      ? {
          'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
        }
      : {}),
  };
}

function getAllowedOrigin(request: Request): string | undefined {
  const originHeader = request.headers.get('origin');

  if (!originHeader || originHeader === 'null') {
    return undefined;
  }

  let origin: string;

  try {
    origin = new URL(originHeader).origin;
  } catch {
    return undefined;
  }

  if (origin === new URL(request.url).origin) {
    return origin;
  }

  const configuredOrigins = [
    process.env.VITE_PUBLIC_APP_URL,
    'https://orix.studio',
    'https://www.orix.studio',
    'https://bolt.diy',
    'https://www.bolt.diy',
  ];

  if (process.env.NODE_ENV === 'development') {
    configuredOrigins.push('http://localhost:5173', 'http://127.0.0.1:5173');
  }

  const allowedOrigins = configuredOrigins.flatMap((value) => {
    if (!value) {
      return [];
    }

    try {
      return [new URL(value).origin];
    } catch {
      return [];
    }
  });

  return allowedOrigins.includes(origin) ? origin : undefined;
}

function applySecurityHeaders(headers: Headers, request: Request) {
  Object.entries(createSecurityHeaders(request)).forEach(([name, value]) => {
    if (name.toLowerCase() !== 'vary') {
      headers.set(name, value);
      return;
    }

    const currentVary = headers.get('Vary');

    if (!currentVary) {
      headers.set('Vary', value);
      return;
    }

    const varyValues = currentVary.split(',').map((item) => item.trim().toLowerCase());

    if (!varyValues.includes('*') && !varyValues.includes(value.toLowerCase())) {
      headers.append('Vary', value);
    }
  });
}

/**
 * Validate API key format (basic validation)
 */
export function validateApiKeyFormat(apiKey: string, provider: string): boolean {
  if (!apiKey || typeof apiKey !== 'string') {
    return false;
  }

  // Basic length checks for different providers
  const minLengths: Record<string, number> = {
    anthropic: 50,
    openai: 50,
    groq: 50,
    google: 30,
    github: 30,
    netlify: 30,
  };

  const minLength = minLengths[provider.toLowerCase()] || 20;

  return apiKey.length >= minLength && !apiKey.includes('your_') && !apiKey.includes('here');
}

/**
 * Sanitize error messages to prevent information leakage
 */
export function sanitizeErrorMessage(error: unknown, isDevelopment = false): string {
  if (isDevelopment) {
    // In development, show full error details
    return error instanceof Error ? error.message : String(error);
  }

  // In production, show generic messages to prevent information leakage
  if (error instanceof Error) {
    // Check for sensitive information in error messages
    if (error.message.includes('API key') || error.message.includes('token') || error.message.includes('secret')) {
      return 'Authentication failed';
    }

    if (error.message.includes('rate limit') || error.message.includes('429')) {
      return 'Rate limit exceeded. Please try again later.';
    }
  }

  return 'An unexpected error occurred';
}

/**
 * Security wrapper for API routes.
 * Note: For routes requiring Supabase authentication, use `withAuthenticatedApi`
 * from `~/lib/.server/auth/guard` rather than `withSecurity`.
 */
export function withSecurity<T extends (args: ActionFunctionArgs | LoaderFunctionArgs) => Promise<Response>>(
  handler: T,
  options: {
    requireAuth?: never;
    rateLimit?: boolean;
    allowMissingIp?: boolean;
    allowedMethods?: string[];
  } = {},
) {
  return async (args: ActionFunctionArgs | LoaderFunctionArgs): Promise<Response> => {
    if ((options as { requireAuth?: boolean }).requireAuth) {
      throw new Error('withSecurity does not enforce authentication; use withAuthenticatedApi instead.');
    }

    const { request } = args;
    const url = new URL(request.url);
    const endpoint = url.pathname;

    if (request.method === 'OPTIONS') {
      const headers = createSecurityHeaders(request);
      const requestedMethod = request.headers.get('access-control-request-method');
      const origin = request.headers.get('origin');

      const allowed =
        !origin ||
        (Boolean(headers['Access-Control-Allow-Origin']) &&
          (!requestedMethod || CORS_METHODS.split(', ').includes(requestedMethod)));

      return new Response(null, { status: allowed ? 204 : 403, headers });
    }

    if (request.headers.has('origin') && !getAllowedOrigin(request)) {
      return new Response('Origin not allowed', {
        status: 403,
        headers: createSecurityHeaders(request),
      });
    }

    // Check allowed methods
    if (options.allowedMethods && !options.allowedMethods.includes(request.method)) {
      return new Response('Method not allowed', {
        status: 405,
        headers: createSecurityHeaders(request),
      });
    }

    // Apply coarse IP rate limiting (protects Supabase Auth on authenticated routes and fails closed for unauth mutations)
    if (options.rateLimit !== false) {
      const rateLimitResult = await checkRateLimitAsync(request, endpoint, args.context);

      if (rateLimitResult.unavailable && !options.allowMissingIp) {
        return new Response('Rate limiting requires trusted client IP configuration', {
          status: 503,
          headers: createSecurityHeaders(request),
        });
      }

      if (!rateLimitResult.unavailable && !rateLimitResult.allowed) {
        return new Response('Rate limit exceeded', {
          status: 429,
          headers: {
            ...createSecurityHeaders(request),
            'Retry-After': Math.ceil((rateLimitResult.resetTime! - Date.now()) / 1000).toString(),
            'X-RateLimit-Reset': rateLimitResult.resetTime!.toString(),
          },
        });
      }
    }

    try {
      // Execute the handler
      const response = await handler(args);

      // Add security headers to response
      const responseHeaders = new Headers(response.headers);
      applySecurityHeaders(responseHeaders, request);

      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: responseHeaders,
      });
    } catch (error) {
      /*
       * `throw new Response(...)` is React Router's control-flow idiom for
       * "stop here with this response". Several routes use it for 400s, and this
       * catch used to swallow every one of them into a 500 — the route's chosen
       * status was silently discarded.
       *
       * Checked FIRST, before the ApiError shape test. A Response also carries a
       * numeric `status` and an object `body`, so it matches that shape too, and
       * serializing its body would turn the response into a stream of `{}`.
       */
      if (error instanceof Response) {
        const responseHeaders = new Headers(error.headers);
        applySecurityHeaders(responseHeaders, request);

        return new Response(error.body, {
          status: error.status,
          statusText: error.statusText,
          headers: responseHeaders,
        });
      }

      /*
       * A route that rejected the request on purpose carries its own status,
       * retryability and message. Collapsing those into 500 is how a malformed
       * request ends up presented to the user as a server fault, and it is what
       * made the client fall back to its generic "Request Failed" alert.
       *
       * Checked structurally rather than by importing ApiError, so this module
       * stays dependency-free for the routes that use it as a rate limiter.
       */
      if (isTypedApiError(error)) {
        return new Response(JSON.stringify(error.body), {
          status: error.status,
          headers: {
            ...createSecurityHeaders(request),
            'Content-Type': 'application/json',
          },
        });
      }

      console.error('Security-wrapped handler error:', error);

      const errorMessage = sanitizeErrorMessage(error, process.env.NODE_ENV === 'development');

      return new Response(
        JSON.stringify({
          error: true,
          message: errorMessage,
        }),
        {
          status: 500,
          headers: {
            ...createSecurityHeaders(request),
            'Content-Type': 'application/json',
          },
        },
      );
    }
  };
}

/**
 * Structural check for an ApiError.
 *
 * Deliberately avoids importing the class: security.ts is imported by routes
 * that have no business pulling in the model-facing error module, and this keeps
 * the check cheap and cycle-free.
 *
 * Note this tests the *shape*, not `name`. Subclasses set their own name
 * (`ValidationError`, `PayloadTooLargeError`, `RequestTimeoutError`), so a
 * `name === 'ApiError'` test would reject exactly the errors carrying the most
 * precise status — the ones it exists to preserve. `body` + numeric `status` is
 * what actually distinguishes them, since a plain Error has neither.
 */
function isTypedApiError(error: unknown): error is { status: number; body: unknown } {
  return (
    typeof error === 'object' &&
    error !== null &&
    'body' in error &&
    'status' in error &&
    typeof (error as { status?: unknown }).status === 'number' &&
    typeof (error as { body?: unknown }).body === 'object' &&
    (error as { body?: unknown }).body !== null
  );
}
