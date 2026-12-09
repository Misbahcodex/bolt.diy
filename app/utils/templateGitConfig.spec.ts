import type { User } from '@supabase/supabase-js';
import { zipSync, strToU8 } from 'fflate';
import { RouterContextProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getTemplates } from './selectStarterTemplate';
import { createSupabaseCookieAdapter } from '~/lib/.server/supabase/cookies';
import * as serverModule from '~/lib/.server/supabase/server';
import { loader } from '~/routes/api.github-template';

const authenticatedTestUser: User = {
  id: 'usr_template_git_config_1',
  app_metadata: {},
  user_metadata: {},
  aud: 'authenticated',
  created_at: '2026-11-25T00:00:00.000Z',
  email: 'template@orix.studio',
  email_confirmed_at: '2026-11-25T00:00:00.000Z',
};

vi.mock('./constants', () => ({
  STARTER_TEMPLATES: [
    {
      name: 'test-starter',
      description: 'Offline test template',
      githubRepo: 'fixture/template',
    },
  ],
}));

const repo = 'fixture/template';

const projectFiles = [
  { name: 'package.json', path: 'package.json', content: '{"name":"test-starter"}' },
  { name: '.gitignore', path: '.gitignore', content: 'node_modules/' },
  { name: '.gitattributes', path: '.gitattributes', content: '* text=auto' },
  { name: 'ci.yml', path: '.github/workflows/ci.yml', content: 'name: CI' },
  { name: '.gitkeep', path: '.gitkeep', content: '' },
];
const metadataFiles = [
  { name: '.git', path: '.git', content: 'gitdir: /tmp/worktree' },
  { name: 'config', path: '.git/config', content: '[core]' },
];

const fixtureFiles = [...projectFiles, ...metadataFiles];

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('GITHUB_TOKEN', '');
  vi.stubEnv('VITE_GITHUB_ACCESS_TOKEN', '');
  vi.stubGlobal('caches', undefined);
  vi.spyOn(serverModule, 'createServerSupabaseClient').mockImplementation((request: Request) => {
    const cookieAdapter = createSupabaseCookieAdapter(request);

    return {
      supabase: {
        auth: {
          getUser: vi.fn().mockResolvedValue({ data: { user: authenticatedTestUser }, error: null }),
        },
      } as never,
      headers: cookieAdapter.headers,
      cookieAdapter,
    };
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe.each(['Node dev', 'Cloudflare Workers'] as const)('GitHub template loader (%s)', (runtime) => {
  beforeEach(() => {
    const entries: Record<string, Uint8Array> = {};

    for (const file of fixtureFiles) {
      entries[`fixture-template-v1/${file.path}`] = strToU8(file.content);
    }

    const archive = zipSync(entries);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === `https://codeload.github.com/${repo}/zip/HEAD`) {
          return new Response(Buffer.from(archive), { status: 200 });
        }

        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );
  });

  async function loadFiles() {
    const request = new Request(`http://localhost/api/github-template?repo=${repo}`);

    const response = await loader({
      request,
      url: new URL(request.url),
      pattern: '/api/github-template',
      context: Object.assign(
        new RouterContextProvider(),
        runtime === 'Cloudflare Workers' ? { cloudflare: { ctx: { waitUntil: vi.fn() } } } : {},
      ),
      params: {},
    } as Parameters<typeof loader>[0]);

    expect(response.status).toBe(200);

    return (await response.json()) as typeof fixtureFiles;
  }

  it('keeps project files whose names start with .git', async () => {
    expect(await loadFiles()).toEqual(expect.arrayContaining(projectFiles));
  });

  it('excludes the .git file and files inside the .git directory', async () => {
    const paths = (await loadFiles()).map((file) => file.path);

    expect(paths).not.toContain('.git');
    expect(paths).not.toContain('.git/config');
  });

  it('returns HTTP 502 with a readable error on GitHub rate limit', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('API rate limit exceeded', { status: 403 })),
    );

    const request = new Request(`http://localhost/api/github-template?repo=${repo}`);

    const response = await loader({
      request,
      url: new URL(request.url),
      pattern: '/api/github-template',
      context: Object.assign(
        new RouterContextProvider(),
        runtime === 'Cloudflare Workers' ? { cloudflare: { ctx: { waitUntil: vi.fn() } } } : {},
      ),
      params: {},
    } as Parameters<typeof loader>[0]);

    expect(response.status).toBe(502);

    const body = (await response.json()) as { error?: string; details?: string };
    expect(`${body.error} ${body.details}`).toMatch(/403|rate limit/i);
  });
});

describe('getTemplates', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === `/api/github-template?repo=${encodeURIComponent(repo)}`) {
          return new Response(JSON.stringify(fixtureFiles));
        }

        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );
  });

  it('includes .git-prefixed project files in the generated import actions', async () => {
    const template = await getTemplates('test-starter');

    expect(template).not.toBeNull();

    for (const file of projectFiles) {
      expect(template!.assistantMessage).toContain(`filePath="${file.path}"`);
      expect(template!.assistantMessage).toContain(file.content);
    }
  });

  it('does not generate import actions for Git metadata', async () => {
    const template = await getTemplates('test-starter');

    expect(template).not.toBeNull();
    expect(template!.assistantMessage).not.toContain('filePath=".git"');
    expect(template!.assistantMessage).not.toContain('filePath=".git/config"');
  });
});
