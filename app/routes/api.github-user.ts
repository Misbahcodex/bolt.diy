import { z } from 'zod';
import { extractBearerToken, encodeRepoPath, readValidatedJsonBody } from '~/lib/.server/api/proxy-helpers';
import { withAuthenticatedApi } from '~/lib/.server/auth/guard';
import { getApiKeysFromCookie } from '~/lib/api/cookies';

const githubUserActionSchema = z.object({
  action: z.enum(['get_repos', 'get_branches', 'get_token', 'search_repos']),
  repo: z.string().trim().min(1).max(300).optional(),
  query: z.string().trim().min(1).max(300).optional(),
  per_page: z.coerce.number().int().min(1).max(100).optional(),
  token: z.string().trim().min(1).optional(),
});

function parseCookieValue(cookieHeader: string | null, name: string): string | undefined {
  if (!cookieHeader) {
    return undefined;
  }

  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    const eqIndex = trimmed.indexOf('=');

    if (eqIndex <= 0) {
      continue;
    }

    if (trimmed.slice(0, eqIndex) === name) {
      try {
        const value = decodeURIComponent(trimmed.slice(eqIndex + 1));
        return value || undefined;
      } catch {
        return trimmed.slice(eqIndex + 1) || undefined;
      }
    }
  }

  return undefined;
}

function resolveCallerGitHubToken(request: Request, explicitToken?: string): string | undefined {
  const cookieHeader = request.headers.get('Cookie');
  const apiKeys = getApiKeysFromCookie(cookieHeader);

  return (
    explicitToken ||
    extractBearerToken(request) ||
    apiKeys.GITHUB_API_KEY ||
    parseCookieValue(cookieHeader, 'githubToken')
  );
}

async function githubUserLoader({ request }: { request: Request }) {
  try {
    const githubToken = resolveCallerGitHubToken(request);

    if (!githubToken) {
      return Response.json({ error: 'GitHub token not found' }, { status: 401 });
    }

    // Make server-side request to GitHub API
    const response = await fetch('https://api.github.com/user', {
      headers: {
        Accept: 'application/vnd.github.v3+json',
        Authorization: `Bearer ${githubToken}`,
        'User-Agent': 'bolt.diy-app',
      },
    });

    if (!response.ok) {
      if (response.status === 401) {
        return Response.json({ error: 'Invalid GitHub token' }, { status: 401 });
      }

      throw new Error(`GitHub API error: ${response.status}`);
    }

    const userData = (await response.json()) as {
      login: string;
      name: string | null;
      avatar_url: string;
      html_url: string;
      type: string;
    };

    return Response.json({
      login: userData.login,
      name: userData.name,
      avatar_url: userData.avatar_url,
      html_url: userData.html_url,
      type: userData.type,
    });
  } catch (error) {
    console.error('Error fetching GitHub user:', error);
    return Response.json(
      {
        error: 'Failed to fetch GitHub user information',
        details: error instanceof Error ? error.message : String(error),
      },
      { status: 500 },
    );
  }
}

export const loader = withAuthenticatedApi(githubUserLoader, {
  rateLimit: true,
  allowedMethods: ['GET'],
  authSource: 'cookie',
});

async function githubUserAction({ request }: { request: Request }) {
  try {
    let rawPayload: unknown;

    // Handle both JSON and form data
    const contentType = request.headers.get('Content-Type') || '';

    if (contentType.includes('application/json')) {
      const parsedJson = await readValidatedJsonBody(request, githubUserActionSchema, {
        invalidMessage: 'Invalid GitHub action request',
      });

      if (!parsedJson.ok) {
        return parsedJson.response;
      }

      rawPayload = parsedJson.data;
    } else {
      const formData = await request.formData();

      const parsedForm = githubUserActionSchema.safeParse({
        action: formData.get('action'),
        repo: formData.get('repo') ?? undefined,
        query: formData.get('query') ?? undefined,
        per_page: formData.get('per_page') ?? undefined,
        token: formData.get('token') ?? undefined,
      });

      if (!parsedForm.success) {
        return Response.json(
          { error: 'Invalid GitHub action request', details: parsedForm.error.issues[0]?.message },
          { status: 400 },
        );
      }

      rawPayload = parsedForm.data;
    }

    const {
      action,
      repo: repoFullName,
      query: searchQuery,
      per_page: perPage = 30,
      token: explicitToken,
    } = rawPayload as z.infer<typeof githubUserActionSchema>;

    const githubToken = resolveCallerGitHubToken(request, explicitToken);

    if (!githubToken) {
      return Response.json({ error: 'GitHub token not found' }, { status: 401 });
    }

    if (action === 'get_repos') {
      // Fetch user repositories
      const response = await fetch('https://api.github.com/user/repos?sort=updated&per_page=100', {
        headers: {
          Accept: 'application/vnd.github.v3+json',
          Authorization: `Bearer ${githubToken}`,
          'User-Agent': 'bolt.diy-app',
        },
      });

      if (!response.ok) {
        throw new Error(`GitHub API error: ${response.status}`);
      }

      const repos = (await response.json()) as Array<{
        id: number;
        name: string;
        full_name: string;
        html_url: string;
        description: string | null;
        private: boolean;
        language: string | null;
        updated_at: string;
        stargazers_count: number;
        forks_count: number;
        topics: string[];
      }>;

      return Response.json({
        repos: repos.map((repo) => ({
          id: repo.id,
          name: repo.name,
          full_name: repo.full_name,
          html_url: repo.html_url,
          description: repo.description,
          private: repo.private,
          language: repo.language,
          updated_at: repo.updated_at,
          stargazers_count: repo.stargazers_count || 0,
          forks_count: repo.forks_count || 0,
          topics: repo.topics || [],
        })),
      });
    }

    if (action === 'get_branches') {
      if (!repoFullName) {
        return Response.json({ error: 'Repository name is required' }, { status: 400 });
      }

      const encodedRepo = encodeRepoPath(repoFullName);

      if (!encodedRepo) {
        return Response.json({ error: 'Invalid repository name' }, { status: 400 });
      }

      // Fetch repository branches
      const response = await fetch(`https://api.github.com/repos/${encodedRepo.encodedPath}/branches`, {
        headers: {
          Accept: 'application/vnd.github.v3+json',
          Authorization: `Bearer ${githubToken}`,
          'User-Agent': 'bolt.diy-app',
        },
      });

      if (!response.ok) {
        throw new Error(`GitHub API error: ${response.status}`);
      }

      const branches = (await response.json()) as Array<{
        name: string;
        commit: {
          sha: string;
          url: string;
        };
        protected: boolean;
      }>;

      return Response.json({
        branches: branches.map((branch) => ({
          name: branch.name,
          commit: {
            sha: branch.commit.sha,
            url: branch.commit.url,
          },
          protected: branch.protected,
        })),
      });
    }

    if (action === 'get_token') {
      // Return the GitHub token for git authentication
      return Response.json({
        token: githubToken,
      });
    }

    if (action === 'search_repos') {
      if (!searchQuery) {
        return Response.json({ error: 'Search query is required' }, { status: 400 });
      }

      // Search repositories using GitHub API
      const response = await fetch(
        `https://api.github.com/search/repositories?q=${encodeURIComponent(searchQuery)}&per_page=${perPage}&sort=updated`,
        {
          headers: {
            Accept: 'application/vnd.github.v3+json',
            Authorization: `Bearer ${githubToken}`,
            'User-Agent': 'bolt.diy-app',
          },
        },
      );

      if (!response.ok) {
        throw new Error(`GitHub API error: ${response.status}`);
      }

      const searchData = (await response.json()) as {
        total_count: number;
        incomplete_results: boolean;
        items: Array<{
          id: number;
          name: string;
          full_name: string;
          html_url: string;
          description: string | null;
          private: boolean;
          language: string | null;
          updated_at: string;
          stargazers_count: number;
          forks_count: number;
          topics: string[];
          owner: {
            login: string;
            avatar_url: string;
          };
        }>;
      };

      return Response.json({
        repos: searchData.items.map((repo) => ({
          id: repo.id,
          name: repo.name,
          full_name: repo.full_name,
          html_url: repo.html_url,
          description: repo.description,
          private: repo.private,
          language: repo.language,
          updated_at: repo.updated_at,
          stargazers_count: repo.stargazers_count || 0,
          forks_count: repo.forks_count || 0,
          topics: repo.topics || [],
          owner: {
            login: repo.owner.login,
            avatar_url: repo.owner.avatar_url,
          },
        })),
        total_count: searchData.total_count,
        incomplete_results: searchData.incomplete_results,
      });
    }

    return Response.json({ error: 'Invalid action' }, { status: 400 });
  } catch (error) {
    console.error('Error in GitHub user action:', error);
    return Response.json(
      {
        error: 'Failed to process GitHub request',
        details: error instanceof Error ? error.message : String(error),
      },
      { status: 500 },
    );
  }
}

export const action = withAuthenticatedApi(githubUserAction, {
  rateLimit: true,
  allowedMethods: ['POST'],
  authSource: 'cookie',
});
