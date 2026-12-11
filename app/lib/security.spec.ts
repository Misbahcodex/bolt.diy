import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  checkRateLimit,
  consumeSecurityRateLimit,
  createSecurityHeaders,
  getTrustedClientIP,
  resetSecurityRateLimiterForTesting,
  setSecurityRateLimiter,
  withSecurity,
} from './security';
import { withAuthenticatedApi } from '~/lib/.server/auth/guard';
import { createSupabaseCookieAdapter } from '~/lib/.server/supabase/cookies';
import * as serverModule from '~/lib/.server/supabase/server';

describe('security middleware', () => {
  describe('checkRateLimit', () => {
    it('allows requests within the limit', () => {
      const request = new Request('https://example.com/api/test', {
        headers: { 'x-real-ip': '192.168.1.1' },
      });

      const result = checkRateLimit(request, '/api/test', { clientAddress: '192.168.1.1' });
      expect(result.allowed).toBe(true);
    });

    it('matches exact endpoints before wildcard rules', () => {
      const ip = '10.0.0.1';

      const chatRequest = new Request('https://example.com/api/chat', {
        headers: { 'x-real-ip': ip },
      });

      // The first request to /api/chat should be allowed
      const result = checkRateLimit(chatRequest, '/api/chat', { clientAddress: ip });
      expect(result.allowed).toBe(true);
    });

    it('blocks requests once rate limit is exceeded', () => {
      const ip = '10.0.0.99';

      const request = new Request('https://example.com/api/llmcall', {
        headers: { 'x-real-ip': ip },
      });

      // /api/llmcall has a limit of 30
      for (let i = 0; i < 30; i++) {
        const res = checkRateLimit(request, '/api/llmcall', { clientAddress: ip });
        expect(res.allowed).toBe(true);
      }

      // 31st request should be blocked
      const blocked = checkRateLimit(request, '/api/llmcall', { clientAddress: ip });
      expect(blocked.allowed).toBe(false);
      expect(blocked.resetTime).toBeGreaterThan(Date.now());
    });

    afterEach(() => {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
      resetSecurityRateLimiterForTesting();
    });

    it('does not use caller-supplied forwarding headers as a trusted identity in production without client IP', () => {
      vi.stubEnv('NODE_ENV', 'production');

      const request = new Request('https://example.com/api/chat', {
        headers: { 'x-forwarded-for': '203.0.113.9', 'x-real-ip': '203.0.113.9' },
      });

      expect(checkRateLimit(request, '/api/chat')).toEqual({ allowed: false, unavailable: true });
    });

    it('falls back to 127.0.0.1 in explicit dev/test mode when client IP is missing', () => {
      vi.stubEnv('NODE_ENV', 'test');

      const request = new Request('https://example.com/api/chat');

      expect(getTrustedClientIP(request)).toBe('127.0.0.1');
      expect(checkRateLimit(request, '/api/chat')).toEqual({ allowed: true });
    });

    it('trusts cf-connecting-ip on Cloudflare Workers and ignores forged x-forwarded-for', () => {
      vi.stubEnv('NODE_ENV', 'production');

      const request = new Request('https://example.com/api/chat', {
        headers: {
          'cf-connecting-ip': '198.51.100.77',
          'x-forwarded-for': '203.0.113.9',
        },
      });
      const workerCtx = {
        cloudflare: {
          ctx: { waitUntil: () => undefined },
        },
      };

      expect(getTrustedClientIP(request, workerCtx)).toBe('198.51.100.77');
    });

    it('skips rate limiting on /api/health even in production without IP', () => {
      vi.stubEnv('NODE_ENV', 'production');

      const request = new Request('https://example.com/api/health');

      expect(checkRateLimit(request, '/api/health')).toEqual({ allowed: true });
    });

    it('in production on Workers with no IP: unauthenticated routes fail closed with 503, authenticated routes proceed via user id', async () => {
      vi.stubEnv('NODE_ENV', 'production');

      const workerCtxNoIp = {
        cloudflare: {
          env: {
            SUPABASE_URL: 'https://orixproj.supabase.co',
            SUPABASE_ANON_KEY: 'anon-test-key',
          },
          ctx: { waitUntil: () => undefined },
        },
      };

      const unauthResponse = await withSecurity(async () => new Response('ok', { status: 200 }), {
        allowedMethods: ['POST'],
      })({
        request: new Request('https://example.com/auth/logout', { method: 'POST' }),
        context: workerCtxNoIp,
        params: {},
      } as never);

      expect(unauthResponse.status).toBe(503);

      vi.spyOn(serverModule, 'createServerSupabaseClient').mockImplementation((request: Request) => {
        const cookieAdapter = createSupabaseCookieAdapter(request);
        return {
          supabase: {
            auth: {
              getUser: vi.fn().mockResolvedValue({
                data: {
                  user: {
                    id: 'usr_worker_no_ip',
                    aud: 'authenticated',
                    email: 'worker@orix.studio',
                    created_at: '2026-12-01T00:00:00Z',
                    app_metadata: {},
                    user_metadata: {},
                  },
                },
                error: null,
              }),
            },
          } as never,
          headers: cookieAdapter.headers,
          cookieAdapter,
        };
      });

      const seenUserKeys: string[] = [];
      setSecurityRateLimiter({
        async consume(key, limit) {
          seenUserKeys.push(key);
          return seenUserKeys.filter((k) => k === key).length <= limit
            ? { allowed: true }
            : { allowed: false, resetTime: Date.now() + 30_000 };
        },
      });

      const authHandler = withAuthenticatedApi(async () => Response.json({ ok: true }), {
        allowedMethods: ['GET'],
      });

      const authRes = await authHandler({
        request: new Request('https://example.com/api/projects', {
          headers: { Cookie: 'sb-orixproj-auth-token=session-1' },
        }),
        context: workerCtxNoIp,
        params: {},
      } as never);

      expect(authRes.status).toBe(200);
      expect(seenUserKeys.some((key) => key.includes('usr_worker_no_ip'))).toBe(true);
    });
  });

  describe('createSecurityHeaders', () => {
    it('provides standard security headers', () => {
      const headers = createSecurityHeaders();
      expect(headers['X-Frame-Options']).toBe('DENY');
      expect(headers['X-Content-Type-Options']).toBe('nosniff');
      expect(headers['Content-Security-Policy']).toBeDefined();
    });
  });

  describe('withSecurity error handling', () => {
    const context = { clientAddress: '10.0.0.1' };

    function invoke(handler: Parameters<typeof withSecurity>[0]) {
      return withSecurity(handler, { allowedMethods: ['POST'] })({
        request: new Request('https://example.com/api/thing', { method: 'POST' }),
        context,
        params: {},
      } as never);
    }

    it('preserves the status of a Response the route threw', async () => {
      /*
       * `throw new Response(..., { status: 400 })` is React Router's idiom for
       * stopping with a specific response. The wrapper used to catch it and
       * return 500, so every deliberate 400 in the routes became an opaque
       * server error in the UI.
       */
      const response = await invoke(() => {
        throw new Response('Invalid or missing model', { status: 400, statusText: 'Bad Request' });
      });

      expect(response.status).toBe(400);
      await expect(response.text()).resolves.toBe('Invalid or missing model');
    });

    it('preserves the status of a typed ApiError and its body', async () => {
      const response = await invoke(() => {
        throw Object.assign(new Error('Invalid chat request.'), {
          name: 'ApiError',
          status: 400,
          body: {
            error: true,
            message: 'Invalid chat request.',
            statusCode: 400,
            isRetryable: false,
            provider: 'OpenAI',
          },
        });
      });

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ statusCode: 400, isRetryable: false, provider: 'OpenAI' });
    });

    it('recognises an ApiError subclass, which renames itself', async () => {
      /*
       * Regression: identifying typed errors by `name === 'ApiError'` rejects
       * every subclass, because each sets its own name. That silently turned the
       * precise statuses (413 too large, 408 timeout, 499 cancelled) back into
       * 500s — the exact outcome this change exists to prevent.
       */
      const response = await invoke(() => {
        throw Object.assign(new Error('Request body is too large.'), {
          name: 'PayloadTooLargeError',
          status: 413,
          code: 'payload_too_large',
          isRetryable: false,
          body: {
            error: true,
            message: 'Request body is too large.',
            statusCode: 413,
            isRetryable: false,
            provider: 'unknown',
          },
        });
      });

      expect(response.status).toBe(413);
      expect(await response.json()).toMatchObject({ statusCode: 413 });
    });

    it('passes through a client-cancelled request as 499, not a server fault', async () => {
      const response = await invoke(() => {
        throw Object.assign(new Error('Request cancelled.'), {
          name: 'RequestAbortedError',
          status: 499,
          body: {
            error: true,
            message: 'Request cancelled.',
            statusCode: 499,
            isRetryable: false,
            provider: 'unknown',
          },
        });
      });

      expect(response.status).toBe(499);
    });

    it('still returns 500 for an unexpected error', async () => {
      const response = await invoke(() => {
        throw new Error('something broke deep in a provider SDK');
      });

      expect(response.status).toBe(500);
    });

    it('does not leak an unexpected error message to the client in production', async () => {
      const response = await invoke(() => {
        throw new Error('failed to fetch https://api.example.com/v1?key=sk-secret');
      });

      const body = (await response.json()) as { message: string };

      expect(body.message).not.toContain('sk-secret');
    });

    it('adds security headers to a passed-through thrown Response', async () => {
      const response = await invoke(() => {
        throw new Response('nope', { status: 403 });
      });

      expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    });

    it('passes the thrown Response body through verbatim', async () => {
      /*
       * A Response also has a numeric `status` and an object `body`, so it
       * matches the ApiError shape test. Checking the ApiError branch first
       * JSON.stringify'd the stream and returned `{}` — the route's message
       * vanished. Pins the branch order.
       */
      const response = await invoke(() => {
        throw Response.json({ detail: 'keep me' }, { status: 422 });
      });

      expect(response.status).toBe(422);
      expect(await response.json()).toEqual({ detail: 'keep me' });
    });

    it('adds security headers to a successful response', async () => {
      const response = await invoke(async () => new Response('ok', { status: 200 }));

      expect(response.status).toBe(200);
      expect(response.headers.get('X-Frame-Options')).toBe('DENY');
    });
  });

  describe('setSecurityRateLimiter', () => {
    afterEach(() => {
      resetSecurityRateLimiterForTesting();
    });

    it('supports async distributed rate limiter adapters inside withSecurity', async () => {
      setSecurityRateLimiter({
        async consume() {
          return {
            allowed: false,
            resetTime: Date.now() + 15000,
          };
        },
      });

      const response = await withSecurity(async () => new Response('ok', { status: 200 }), {
        allowedMethods: ['POST'],
      })({
        request: new Request('https://example.com/api/thing', { method: 'POST' }),
        context: { clientAddress: '10.0.0.2' },
        params: {},
      } as never);

      expect(response.status).toBe(429);
      expect(response.headers.get('Retry-After')).toBeDefined();
    });

    it('routes consumeSecurityRateLimit calls through the active distributed adapter', async () => {
      const seenKeys: string[] = [];
      setSecurityRateLimiter({
        async consume(key, limit) {
          seenKeys.push(key);
          return seenKeys.length <= limit ? { allowed: true } : { allowed: false, resetTime: Date.now() + 30_000 };
        },
      });

      const first = await consumeSecurityRateLimit({ key: 'bug-report:10.0.0.5', limit: 1, windowMs: 60_000 });
      const second = await consumeSecurityRateLimit({ key: 'bug-report:10.0.0.5', limit: 1, windowMs: 60_000 });

      expect(first.allowed).toBe(true);
      expect(second.allowed).toBe(false);
      expect(seenKeys).toEqual(['bug-report:10.0.0.5', 'bug-report:10.0.0.5']);
    });
  });
});
