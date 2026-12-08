import type { User } from '@supabase/supabase-js';
import JSZip from 'jszip';
import { RouterContextProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loader } from './api.github-template';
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

describe('GitHub template loader', () => {
  beforeEach(() => {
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
  });

  it('rejects unauthenticated requests with 401', async () => {
    mockGetUser.mockResolvedValueOnce({ data: { user: null }, error: { message: 'Missing session', status: 400 } });

    const request = new Request('http://localhost/api/github-template?repo=blueberry-llm/bolt-astro-basic-template');
    const response = await loader({
      request,
      url: new URL(request.url),
      pattern: '/api/github-template',
      context: Object.assign(new RouterContextProvider(), {
        cloudflare: { ctx: { waitUntil: () => undefined } },
      }),
      params: {},
    } as Parameters<typeof loader>[0]);

    expect(response.status).toBe(401);
  });

  it('uses the default branch archive when GitHub has no available release', async () => {
    const zip = new JSZip();
    zip.file('bolt-astro-basic-template-main/package.json', '{"scripts":{"dev":"astro dev"}}');

    const archive = await zip.generateAsync({ type: 'arraybuffer' });

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(new Response(archive));
    vi.stubGlobal('fetch', fetchMock);

    const request = new Request('http://localhost/api/github-template?repo=blueberry-llm/bolt-astro-basic-template');
    const response = await loader({
      request,
      url: new URL(request.url),
      pattern: '/api/github-template',
      context: Object.assign(new RouterContextProvider(), {
        cloudflare: { ctx: { waitUntil: () => undefined } },
      }),
      params: {},
    } as Parameters<typeof loader>[0]);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual([
      {
        name: 'package.json',
        path: 'package.json',
        content: '{"scripts":{"dev":"astro dev"}}',
      },
    ]);
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'https://codeload.github.com/blueberry-llm/bolt-astro-basic-template/zip/refs/heads/main',
    );
  });
});
