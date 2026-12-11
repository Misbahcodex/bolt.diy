import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockOctokit } = vi.hoisted(() => {
  const mockOctokit = {
    repos: {
      get: vi.fn(),
      createForAuthenticatedUser: vi.fn(),
    },
    git: {
      getRef: vi.fn(),
      createBlob: vi.fn(),
      createTree: vi.fn(),
      createCommit: vi.fn(),
      createRef: vi.fn(),
      updateRef: vi.fn(),
    },
  };

  return { mockOctokit };
});

vi.mock('@octokit/rest', () => ({
  Octokit: class MockOctokit {
    repos = mockOctokit.repos;
    git = mockOctokit.git;
  },
}));

import { GitHubDeploymentService } from './githubDeploymentService';

describe('GitHubDeploymentService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.setItem(
      'github_connection',
      JSON.stringify({
        token: 'ghp_test',
        user: { login: 'coffee-owner' },
      }),
    );

    mockOctokit.repos.get.mockResolvedValue({
      data: { default_branch: 'main' },
    });
    mockOctokit.git.createBlob.mockImplementation(async ({ content }: { content: string }) => ({
      data: { sha: `blob-${content.length}` },
    }));
    mockOctokit.git.createTree.mockResolvedValue({ data: { sha: 'tree-sha-1' } });
    mockOctokit.git.createCommit.mockResolvedValue({ data: { sha: 'commit-sha-1' } });
    mockOctokit.git.createRef.mockResolvedValue({ data: {} });
    mockOctokit.git.updateRef.mockResolvedValue({ data: {} });
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('pushes UTF-8 files (em-dash, emojis, accents) and initializes an empty repo returning 409', async () => {
    mockOctokit.git.getRef.mockRejectedValueOnce(Object.assign(new Error('Git Repository is empty.'), { status: 409 }));

    const service = new GitHubDeploymentService();

    const pushed = await service.pushFiles(
      'https://github.com/coffee-owner/corner-crema',
      {
        'index.html': '<title>Corner & Crema — Café ☕</title>',
        'src/App.tsx': 'export default function App() { return <h1>“Espresso”</h1>; }',
      },
      'ghp_test',
    );

    expect(pushed).toHaveLength(2);
    expect(mockOctokit.git.createCommit).toHaveBeenCalledWith(expect.objectContaining({ message: 'Initial commit' }));
    expect(mockOctokit.git.createCommit).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Deploy from ORIX Studio' }),
    );
    expect(mockOctokit.git.updateRef).toHaveBeenCalled();
  });
});
