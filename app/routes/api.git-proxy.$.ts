import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { withAuthenticatedApi, type AuthenticatedRouteArgs } from '~/lib/.server/auth/guard';
import { consumeEndpointRateLimit } from '~/lib/.server/rate-limit';
import { validatePublicHttpUrl } from '~/lib/services/webTools.server';

export const ALLOWED_GIT_PROXY_HOSTS = ['github.com', 'gitlab.com', 'bitbucket.org', 'codeberg.org'] as const;

const ALLOWED_GIT_HOST_SET = new Set<string>(ALLOWED_GIT_PROXY_HOSTS);
const MAX_REDIRECT_HOPS = 3;
const MAX_PROXY_RESPONSE_BYTES = 50 * 1024 * 1024; // 50 MB cap
const PROXY_TIMEOUT_MS = 30_000;
const GIT_PROXY_RATE_LIMIT = 60;
const GIT_PROXY_WINDOW_MS = 60_000;

// Minimal headers required by Git smart HTTP protocol (never forward cookies/forwarded headers)
const ALLOW_HEADERS = [
  'accept',
  'accept-encoding',
  'accept-language',
  'authorization',
  'cache-control',
  'content-length',
  'content-type',
  'git-protocol',
  'pragma',
  'range',
  'user-agent',
];

// Headers to expose from the target server's response
const EXPOSE_HEADERS = [
  'accept-ranges',
  'age',
  'cache-control',
  'content-length',
  'content-language',
  'content-type',
  'date',
  'etag',
  'expires',
  'last-modified',
  'pragma',
  'server',
  'transfer-encoding',
  'vary',
  'x-github-request-id',
  'x-redirected-url',
];

function assertAllowedGitUrl(rawUrl: string): URL {
  const parsed = validatePublicHttpUrl(rawUrl);

  if (parsed.protocol !== 'https:' || parsed.port) {
    throw new Error('Only standard HTTPS git remotes are allowed');
  }

  return parsed;
}

function toBoundedStream(stream: ReadableStream<Uint8Array>, maxBytes: number): ReadableStream<Uint8Array> {
  let received = 0;

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const reader = stream.getReader();

      try {
        while (true) {
          const { done, value } = await reader.read();

          if (done) {
            controller.close();
            break;
          }

          received += value.byteLength;

          if (received > maxBytes) {
            await reader.cancel().catch(() => undefined);
            controller.error(new Error('Git proxy response exceeded size limit'));
            break;
          }

          controller.enqueue(value);
        }
      } catch (err) {
        controller.error(err);
      } finally {
        reader.releaseLock();
      }
    },
  });
}

// Handle authenticated GET/POST HTTP methods
export const action = withAuthenticatedApi(
  async ({ request, params, auth, context }: ActionFunctionArgs & AuthenticatedRouteArgs) =>
    handleProxyRequest(request, params['*'], auth.user.id, context),
  {
    allowedMethods: ['POST'],
    authSource: 'cookie',
    rateLimit: false,
  },
);

export const loader = withAuthenticatedApi(
  async ({ request, params, auth, context }: LoaderFunctionArgs & AuthenticatedRouteArgs) =>
    handleProxyRequest(request, params['*'], auth.user.id, context),
  {
    allowedMethods: ['GET'],
    authSource: 'cookie',
    rateLimit: false,
  },
);

async function handleProxyRequest(request: Request, path: string | undefined, userId: string, context?: unknown) {
  try {
    if (!path) {
      return Response.json({ error: 'Invalid proxy URL format' }, { status: 400 });
    }

    // Handle CORS preflight request
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 200,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
          'Access-Control-Allow-Headers': ALLOW_HEADERS.join(', '),
          'Access-Control-Expose-Headers': EXPOSE_HEADERS.join(', '),
          'Access-Control-Max-Age': '86400',
        },
      });
    }

    const rateLimitResult = await consumeEndpointRateLimit({
      key: `git-proxy:user:${userId}`,
      limit: GIT_PROXY_RATE_LIMIT,
      windowMs: GIT_PROXY_WINDOW_MS,
      context,
    });

    if (!rateLimitResult.allowed) {
      const retryAfter = rateLimitResult.resetTime
        ? String(Math.max(1, Math.ceil((rateLimitResult.resetTime - Date.now()) / 1000)))
        : '60';

      return Response.json(
        { error: 'Rate limit exceeded. Try again later.' },
        { status: 429, headers: { 'Retry-After': retryAfter } },
      );
    }

    // Extract domain and remaining path
    const parts = path.match(/([^/]+)\/?(.*)/);

    if (!parts) {
      return Response.json({ error: 'Invalid path format' }, { status: 400 });
    }

    const domain = parts[1];
    const remainingPath = parts[2] || '';

    // Reconstruct target URL and enforce public HTTPS + explicit git host allowlist
    const url = new URL(request.url);
    const candidateURL = `https://${domain}/${remainingPath}${url.search}`;

    let currentUrl: URL;

    try {
      currentUrl = assertAllowedGitUrl(candidateURL);
    } catch (error) {
      return Response.json(
        { error: error instanceof Error ? error.message : 'Disallowed proxy target URL' },
        { status: 400 },
      );
    }

    if (!ALLOWED_GIT_HOST_SET.has(currentUrl.hostname.toLowerCase())) {
      return Response.json({ error: `Disallowed git proxy host: ${currentUrl.hostname}` }, { status: 403 });
    }

    const headers = new Headers();

    for (const header of ALLOW_HEADERS) {
      if (request.headers.has(header)) {
        headers.set(header, request.headers.get(header)!);
      }
    }

    if (!headers.has('user-agent') || !headers.get('user-agent')?.startsWith('git/')) {
      headers.set('User-Agent', 'git/@isomorphic-git/cors-proxy');
    }

    const hasRequestBody = !['GET', 'HEAD'].includes(request.method);
    const bufferedBody = hasRequestBody && request.body ? await request.arrayBuffer() : undefined;

    const timeoutSignal = AbortSignal.timeout(PROXY_TIMEOUT_MS);
    const signal = request.signal ? AbortSignal.any([request.signal, timeoutSignal]) : timeoutSignal;

    let response: Response | undefined;
    let redirectCount = 0;

    while (true) {
      headers.set('Host', currentUrl.host);

      const fetchOptions: RequestInit & { duplex?: 'half' } = {
        method: request.method,
        headers,
        redirect: 'manual',
        signal,
      };

      if (hasRequestBody && bufferedBody !== undefined) {
        fetchOptions.body = bufferedBody;
      }

      response = await fetch(currentUrl.toString(), fetchOptions);

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('Location');

        if (!location) {
          break;
        }

        if (redirectCount >= MAX_REDIRECT_HOPS) {
          return Response.json({ error: 'Too many redirects from git remote' }, { status: 502 });
        }

        redirectCount += 1;

        try {
          currentUrl = assertAllowedGitUrl(new URL(location, currentUrl).toString());
        } catch (error) {
          return Response.json(
            { error: error instanceof Error ? error.message : 'Disallowed redirect target URL' },
            { status: 400 },
          );
        }

        if (!ALLOWED_GIT_HOST_SET.has(currentUrl.hostname.toLowerCase())) {
          return Response.json(
            { error: `Disallowed redirect git proxy host: ${currentUrl.hostname}` },
            { status: 403 },
          );
        }

        continue;
      }

      break;
    }

    const declaredLength = Number(response.headers.get('Content-Length'));

    if (Number.isFinite(declaredLength) && declaredLength > MAX_PROXY_RESPONSE_BYTES) {
      return Response.json({ error: 'Git proxy response exceeds size limit' }, { status: 413 });
    }

    // Create response headers
    const responseHeaders = new Headers();

    responseHeaders.set('Access-Control-Allow-Origin', '*');
    responseHeaders.set('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
    responseHeaders.set('Access-Control-Allow-Headers', ALLOW_HEADERS.join(', '));
    responseHeaders.set('Access-Control-Expose-Headers', EXPOSE_HEADERS.join(', '));

    for (const header of EXPOSE_HEADERS) {
      if (header === 'content-length') {
        continue;
      }

      if (response.headers.has(header)) {
        responseHeaders.set(header, response.headers.get(header)!);
      }
    }

    if (redirectCount > 0) {
      responseHeaders.set('x-redirected-url', currentUrl.toString());
    }

    const bodyStream = response.body ? toBoundedStream(response.body, MAX_PROXY_RESPONSE_BYTES) : null;

    return new Response(bodyStream, {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    });
  } catch (error) {
    console.error('Proxy error:', error);
    return Response.json(
      {
        error: 'Proxy error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      { status: 500 },
    );
  }
}
