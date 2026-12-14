import type { User } from '@supabase/supabase-js';
import { zipSync, strToU8 } from 'fflate';
import { RouterContextProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  loader,
  MAX_ARCHIVE_BYTES,
  MAX_FILE_BYTES,
  MAX_FILE_COUNT,
  MAX_UNCOMPRESSED_BYTES,
} from './api.github-template';
import { createSupabaseCookieAdapter } from '~/lib/.server/supabase/cookies';
import * as serverModule from '~/lib/.server/supabase/server';

const mockGetUser = vi.fn();

const verifiedUser: User = {
  id: 'usr_github_tmpl_1',
  app_metadata: {},
  user_metadata: {},
  aud: 'authenticated',
  created_at: '2026-11-25T00:00:00.000Z',
  email: 'template@orix.studio',
  email_confirmed_at: '2026-11-25T00:00:00.000Z',
};

function makeContext(envOverrides: Record<string, string | undefined> = {}) {
  return Object.assign(new RouterContextProvider(), {
    cloudflare: {
      env: envOverrides,
      ctx: { waitUntil: vi.fn() },
    },
  }) as Parameters<typeof loader>[0]['context'];
}

function callLoader(
  repo = 'blueberry-llm/bolt-astro-basic-template',
  envOverrides: Record<string, string | undefined> = {},
) {
  const request = new Request(`http://localhost/api/github-template?repo=${encodeURIComponent(repo)}`);

  return loader({
    request,
    url: new URL(request.url),
    pattern: '/api/github-template',
    context: makeContext(envOverrides),
    params: {},
  } as Parameters<typeof loader>[0]);
}

function buildMinimalZipWithCorruptOversizedDeflateEntry(entryName: string, declaredOriginalSize: number): Uint8Array {
  const nameBytes = strToU8(entryName);
  const compData = new Uint8Array(60_000);
  compData.fill(0xff); // invalid deflate stream: inflateSync would fail if called

  const localHeader = new Uint8Array(30 + nameBytes.length);
  const ldv = new DataView(localHeader.buffer);
  ldv.setUint32(0, 0x04034b50, true);
  ldv.setUint16(4, 20, true);
  ldv.setUint16(8, 8, true); // compression: deflate
  ldv.setUint32(18, compData.length, true);
  ldv.setUint32(22, declaredOriginalSize, true);
  ldv.setUint16(26, nameBytes.length, true);
  localHeader.set(nameBytes, 30);

  const centralHeader = new Uint8Array(46 + nameBytes.length);
  const cdv = new DataView(centralHeader.buffer);
  cdv.setUint32(0, 0x02014b50, true);
  cdv.setUint16(4, 20, true);
  cdv.setUint16(6, 20, true);
  cdv.setUint16(10, 8, true); // compression: deflate
  cdv.setUint32(20, compData.length, true);
  cdv.setUint32(24, declaredOriginalSize, true);
  cdv.setUint16(28, nameBytes.length, true);
  cdv.setUint32(42, 0, true);
  centralHeader.set(nameBytes, 46);

  const centralOffset = localHeader.length + compData.length;
  const eocd = new Uint8Array(22);
  const edv = new DataView(eocd.buffer);
  edv.setUint32(0, 0x06054b50, true);
  edv.setUint16(8, 1, true);
  edv.setUint16(10, 1, true);
  edv.setUint32(12, centralHeader.length, true);
  edv.setUint32(16, centralOffset, true);

  const out = new Uint8Array(centralOffset + centralHeader.length + eocd.length);
  out.set(localHeader, 0);
  out.set(compData, localHeader.length);
  out.set(centralHeader, centralOffset);
  out.set(eocd, centralOffset + centralHeader.length);

  return out;
}

describe('GitHub template loader', () => {
  beforeEach(() => {
    vi.stubEnv('GITHUB_TOKEN', '');
    mockGetUser.mockReset();
    mockGetUser.mockResolvedValue({ data: { user: verifiedUser }, error: null });

    vi.spyOn(serverModule, 'createServerSupabaseClient').mockImplementation((request: Request) => {
      const cookieAdapter = createSupabaseCookieAdapter(request);

      return {
        supabase: { auth: { getUser: mockGetUser } } as never,
        headers: cookieAdapter.headers,
        cookieAdapter,
      };
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('rejects unauthenticated requests with 401', async () => {
    mockGetUser.mockResolvedValueOnce({ data: { user: null }, error: { message: 'Missing session', status: 400 } });

    const response = await callLoader();
    expect(response.status).toBe(401);
  });

  it('downloads one codeload zip/HEAD archive, strips the top folder, and skips .git, node_modules, and binary files', async () => {
    const archive = zipSync({
      'bolt-astro-basic-template-abc123/package.json': strToU8('{"scripts":{"dev":"astro dev"}}'),
      'bolt-astro-basic-template-abc123/src/index.ts': strToU8('export const ok = true;'),
      'bolt-astro-basic-template-abc123/.git/config': strToU8('[core]'),
      'bolt-astro-basic-template-abc123/node_modules/pkg/index.js': strToU8('module.exports = 1;'),
      'bolt-astro-basic-template-abc123/logo.png': new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00]),
    });

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(Buffer.from(archive), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const response = await callLoader();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual([
      { name: 'package.json', path: 'package.json', content: '{"scripts":{"dev":"astro dev"}}' },
      { name: 'index.ts', path: 'src/index.ts', content: 'export const ok = true;' },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://codeload.github.com/blueberry-llm/bolt-astro-basic-template/zip/HEAD',
    );
  });

  it.each([
    ['403 rate limit', async () => new Response('rate limit', { status: 403 })],
    ['500 upstream', async () => new Response('server error', { status: 500 })],
    ['network failure', async () => Promise.reject(new Error('socket hang up'))],
    [
      'empty archive',
      async () =>
        new Response(Buffer.from(zipSync({ 'repo-head/empty.bin': new Uint8Array([0, 1, 2]) })), { status: 200 }),
    ],
  ])('returns 502 with a clear error message on %s and caches nothing', async (_label, mockFetch) => {
    const cachePut = vi.fn(async () => undefined);
    vi.stubGlobal('caches', {
      default: {
        match: vi.fn(async () => undefined),
        put: cachePut,
      },
    });
    vi.stubGlobal('fetch', vi.fn(mockFetch));

    const response = await callLoader();
    expect(response.status).toBe(502);

    const body = (await response.json()) as { error?: string; details?: string };
    expect(body.error).toBeTruthy();
    expect(cachePut).not.toHaveBeenCalled();
  });

  it.each([
    ['traversal', 'repo-sha/../../etc/passwd'],
    ['absolute path', '/etc/passwd'],
    ['backslash', 'repo-sha\\src\\index.ts'],
  ])('rejects archives containing unsafe %s paths with 502', async (_label, badPath) => {
    const archive = zipSync({
      'repo-sha/package.json': strToU8('{}'),
      [badPath]: strToU8('malicious'),
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(Buffer.from(archive), { status: 200 })),
    );

    const response = await callLoader();
    expect(response.status).toBe(502);

    const body = (await response.json()) as { error?: string; details?: string };
    expect(`${body.error} ${body.details}`).toMatch(/unsafe|invalid|path/i);
  });

  it('rejects a zip-bomb entry whose declared originalSize exceeds the limit WITHOUT inflating it', async () => {
    // Payload has invalid deflate bytes, so only a pre-inflate filter check produces the size-limit error instead of deflate failure.
    const zipBomb = buildMinimalZipWithCorruptOversizedDeflateEntry('repo-sha/src/huge.ts', MAX_FILE_BYTES + 1024);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(Buffer.from(zipBomb), { status: 200 })),
    );

    const response = await callLoader();
    expect(response.status).toBe(502);

    const body = (await response.json()) as { error?: string; details?: string };
    expect(`${body.error} ${body.details}`).toMatch(/5\s*MB|single[- ]file|size limit/i);
    expect(`${body.error} ${body.details}`).not.toMatch(/unexpected EOF|invalid block/i);
  });

  it('skips oversized binary files with a warning instead of failing', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const largeBinary = new Uint8Array(MAX_FILE_BYTES + 1024);
    largeBinary[0] = 0;

    const archive = zipSync({
      'repo-sha/package.json': strToU8('{"name":"ok"}'),
      'repo-sha/assets/video.mp4': largeBinary,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(Buffer.from(archive), { status: 200 })),
    );

    const response = await callLoader();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual([
      { name: 'package.json', path: 'package.json', content: '{"name":"ok"}' },
    ]);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringMatching(/video\.mp4/));
  });

  it(
    'rejects archives exceeding compressed size, total uncompressed size, or file count limits',
    async () => {
      // 1. Compressed Content-Length over 15 MB
      vi.stubGlobal(
        'fetch',
        vi.fn(
          async () =>
            new Response(new Uint8Array(0), {
              status: 200,
              headers: { 'Content-Length': String(MAX_ARCHIVE_BYTES + 1) },
            }),
        ),
      );

      let response = await callLoader();
      expect(response.status).toBe(502);
      expect(JSON.stringify(await response.json())).toMatch(/compressed|15\s*MB/i);

      // 2. Total uncompressed size over 40 MB (across 9 x 4.8 MB text files -> each < 5 MB, total > 40 MB)
      const perFile = 4.8 * 1024 * 1024;
      const manyBigTextFiles: Record<string, Uint8Array> = {};

      for (let i = 0; i < Math.ceil(MAX_UNCOMPRESSED_BYTES / perFile) + 1; i++) {
        manyBigTextFiles[`repo-sha/file-${i}.txt`] = new Uint8Array(perFile).fill(97);
      }

      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(Buffer.from(zipSync(manyBigTextFiles)), { status: 200 })),
      );
      response = await callLoader();
      expect(response.status).toBe(502);
      expect(JSON.stringify(await response.json())).toMatch(/uncompressed|40\s*MB/i);

      // 3. Over MAX_FILE_COUNT (3000 files)
      const tooManyFiles: Record<string, Uint8Array> = {};

      for (let i = 0; i <= MAX_FILE_COUNT; i++) {
        tooManyFiles[`repo-sha/f${i}.txt`] = strToU8('x');
      }

      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(Buffer.from(zipSync(tooManyFiles)), { status: 200 })),
      );
      response = await callLoader();
      expect(response.status).toBe(502);
      expect(JSON.stringify(await response.json())).toMatch(/file count|3000/i);
    },

    // Allocating and zipping >40 MB / 3,000+ test buffers exceeds 5000ms under full-suite CPU load.
    30_000,
  );

  it('uses Cloudflare caches.default for 1-hour cache hits and falls back cleanly when caches is undefined', async () => {
    const archive = zipSync({
      'repo-sha/package.json': strToU8('{"name":"cached"}'),
    });

    const store = new Map<string, Response>();
    const cacheMatch = vi.fn(async (req: Request) => store.get(req.url)?.clone());

    const cachePut = vi.fn(async (req: Request, res: Response) => {
      store.set(req.url, res.clone());
    });

    vi.stubGlobal('caches', { default: { match: cacheMatch, put: cachePut } });

    const fetchMock = vi.fn<typeof fetch>(async () => new Response(Buffer.from(archive), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const first = await callLoader();
    expect(first.status).toBe(200);
    expect(cachePut).toHaveBeenCalledTimes(1);
    expect(cachePut.mock.calls[0][1].headers.get('Cache-Control')).toContain('max-age=3600');

    const second = await callLoader();
    expect(second.status).toBe(200);
    await expect(second.json()).resolves.toEqual([
      { name: 'package.json', path: 'package.json', content: '{"name":"cached"}' },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Without caches global (local dev)
    vi.stubGlobal('caches', undefined);

    const third = await callLoader();
    expect(third.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('sends Authorization only to GitHub hosts when GITHUB_TOKEN is set and omits it without a token or across third-party redirects', async () => {
    const archive = zipSync({ 'repo-sha/package.json': strToU8('{"ok":true}') });
    vi.stubGlobal('caches', undefined);

    // 1. Without token -> no Authorization header
    const noTokenFetch = vi.fn<typeof fetch>(async () => new Response(Buffer.from(archive), { status: 200 }));
    vi.stubGlobal('fetch', noTokenFetch);
    await callLoader();

    const noAuthHeaders = new Headers(noTokenFetch.mock.calls[0][1]?.headers);
    expect(noAuthHeaders.has('Authorization')).toBe(false);

    // 2. With token + redirect to non-GitHub host -> Authorization on codeload, omitted on redirect host
    const redirectFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { Location: 'https://cdn.example.com/archive.zip' },
        }),
      )
      .mockResolvedValueOnce(new Response(Buffer.from(archive), { status: 200 }));
    vi.stubGlobal('fetch', redirectFetch);

    const response = await callLoader('blueberry-llm/bolt-astro-basic-template', { GITHUB_TOKEN: 'secret_tok' });
    expect(response.status).toBe(200);

    const firstHeaders = new Headers(redirectFetch.mock.calls[0][1]?.headers);
    const secondHeaders = new Headers(redirectFetch.mock.calls[1][1]?.headers);
    expect(firstHeaders.get('Authorization')).toBe('Bearer secret_tok');
    expect(secondHeaders.has('Authorization')).toBe(false);
  });
});

async function canReachCodeload(): Promise<boolean> {
  try {
    const probe = await fetch('https://codeload.github.com/blueberry-llm/vanilla-vite-template/zip/HEAD', {
      method: 'HEAD',
      signal: AbortSignal.timeout(4000),
    });

    return probe.ok;
  } catch {
    return false;
  }
}

const liveNetworkAvailable = await canReachCodeload();

if (!liveNetworkAvailable) {
  console.warn('[template:smoke] Skipping live GitHub smoke test: codeload.github.com is unreachable.');
}

describe.skipIf(!liveNetworkAvailable)('Live GitHub template archive smoke test', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('downloads and extracts a real public template well within safety limits', async () => {
    const mockUser: User = {
      id: 'usr_smoke_1',
      app_metadata: {},
      user_metadata: {},
      aud: 'authenticated',
      created_at: '2026-11-25T00:00:00.000Z',
      email: 'smoke@orix.studio',
      email_confirmed_at: '2026-11-25T00:00:00.000Z',
    };

    vi.spyOn(serverModule, 'createServerSupabaseClient').mockImplementation((request: Request) => {
      const cookieAdapter = createSupabaseCookieAdapter(request);

      return {
        supabase: { auth: { getUser: vi.fn().mockResolvedValue({ data: { user: mockUser }, error: null }) } } as never,
        headers: cookieAdapter.headers,
        cookieAdapter,
      };
    });

    const response = await callLoader('blueberry-llm/vanilla-vite-template');
    expect(response.status).toBe(200);

    const files = (await response.json()) as Array<{ name: string; path: string; content: string }>;
    const totalBytes = files.reduce((sum, file) => sum + new TextEncoder().encode(file.content).byteLength, 0);

    console.info(`[template:smoke] vanilla-vite-template: ${files.length} files, ${totalBytes} bytes total`);

    expect(files.length).toBeGreaterThan(0);
    expect(files.length).toBeLessThan(MAX_FILE_COUNT);
    expect(totalBytes).toBeLessThan(MAX_UNCOMPRESSED_BYTES);
    expect(files.some((file) => file.path === 'package.json')).toBe(true);
  }, 20_000);
});
