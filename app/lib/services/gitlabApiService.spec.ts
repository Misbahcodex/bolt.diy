import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitLabApiService } from './gitlabApiService';

describe('GitLabApiService updateProjectWithFiles', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('uses update for existing files and create for new files on the repository default branch', async () => {
    const commitPayloads: Array<{
      branch: string;
      commit_message: string;
      actions: Array<{ action: string; file_path: string }>;
    }> = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);

      if (url.includes('/repository/tree')) {
        return new Response(JSON.stringify([{ path: 'index.html', type: 'blob' }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.includes('/repository/commits') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}'));
        commitPayloads.push(body);

        return new Response(JSON.stringify({ id: 'commit-1' }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const api = new GitLabApiService('glpat_test', 'https://gitlab.com');

    await api.updateProjectWithFiles(
      42,
      {
        'index.html': '<h1>Updated</h1>',
        'src/NewSection.tsx': 'export function NewSection() { return null; }',
      },
      'master',
    );

    expect(commitPayloads).toHaveLength(1);
    expect(commitPayloads[0]!.branch).toBe('master');
    expect(commitPayloads[0]!.commit_message).toBe('Update from ORIX Studio');
    expect(commitPayloads[0]!.actions).toEqual([
      expect.objectContaining({ action: 'update', file_path: 'index.html' }),
      expect.objectContaining({ action: 'create', file_path: 'src/NewSection.tsx' }),
    ]);
  });
});
