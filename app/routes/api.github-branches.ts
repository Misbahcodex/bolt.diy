import { z } from 'zod';
import { extractBearerToken, readValidatedJsonBody } from '~/lib/.server/api/proxy-helpers';
import { withAuthenticatedApi } from '~/lib/.server/auth/guard';
import { getApiKeysFromCookie } from '~/lib/api/cookies';

const githubBranchesBodySchema = z.object({
  owner: z.string().trim().min(1).max(200),
  repo: z.string().trim().min(1).max(200),
  token: z.string().trim().min(1).optional(),
});

interface GitHubBranch {
  name: string;
  commit: {
    sha: string;
    url: string;
  };
  protected: boolean;
}

interface BranchInfo {
  name: string;
  sha: string;
  protected: boolean;
  isDefault: boolean;
}

function isTraversalSegment(segment: string): boolean {
  return segment === '.' || segment === '..';
}

async function githubBranchesLoader({ request }: { request: Request }) {
  try {
    let owner: string;
    let repo: string;
    let githubToken: string;

    const cookieHeader = request.headers.get('Cookie');
    const apiKeys = getApiKeysFromCookie(cookieHeader);
    const callerCookieOrHeaderToken = extractBearerToken(request) || apiKeys.GITHUB_API_KEY || '';

    if (request.method === 'POST') {
      // Handle POST request with validated body (from BranchSelector)
      const parsedBody = await readValidatedJsonBody(request, githubBranchesBodySchema, {
        invalidMessage: 'Owner and repo parameters are required',
      });

      if (!parsedBody.ok) {
        return parsedBody.response;
      }

      owner = parsedBody.data.owner;
      repo = parsedBody.data.repo;
      githubToken = parsedBody.data.token || callerCookieOrHeaderToken;

      if (!githubToken) {
        return Response.json({ error: 'GitHub token is required' }, { status: 400 });
      }
    } else {
      // Handle GET request with params and caller cookie/header token
      const url = new URL(request.url);
      owner = (url.searchParams.get('owner') || '').trim();
      repo = (url.searchParams.get('repo') || '').trim();

      if (!owner || !repo) {
        return Response.json({ error: 'Owner and repo parameters are required' }, { status: 400 });
      }

      githubToken = callerCookieOrHeaderToken;
    }

    if (isTraversalSegment(owner) || isTraversalSegment(repo)) {
      return Response.json({ error: 'Invalid owner or repo parameter' }, { status: 400 });
    }

    if (!githubToken) {
      return Response.json({ error: 'GitHub token not found' }, { status: 401 });
    }

    const encodedOwner = encodeURIComponent(owner);
    const encodedRepo = encodeURIComponent(repo);

    // First, get repository info to know the default branch
    const repoResponse = await fetch(`https://api.github.com/repos/${encodedOwner}/${encodedRepo}`, {
      headers: {
        Accept: 'application/vnd.github.v3+json',
        Authorization: `Bearer ${githubToken}`,
        'User-Agent': 'bolt.diy-app',
      },
    });

    if (!repoResponse.ok) {
      if (repoResponse.status === 404) {
        return Response.json({ error: 'Repository not found' }, { status: 404 });
      }

      if (repoResponse.status === 401) {
        return Response.json({ error: 'Invalid GitHub token' }, { status: 401 });
      }

      throw new Error(`GitHub API error: ${repoResponse.status}`);
    }

    const repoInfo: any = await repoResponse.json();
    const defaultBranch = repoInfo.default_branch;

    // Fetch branches
    const branchesResponse = await fetch(
      `https://api.github.com/repos/${encodedOwner}/${encodedRepo}/branches?per_page=100`,
      {
        headers: {
          Accept: 'application/vnd.github.v3+json',
          Authorization: `Bearer ${githubToken}`,
          'User-Agent': 'bolt.diy-app',
        },
      },
    );

    if (!branchesResponse.ok) {
      throw new Error(`Failed to fetch branches: ${branchesResponse.status}`);
    }

    const branches: GitHubBranch[] = await branchesResponse.json();

    // Transform to our format
    const transformedBranches: BranchInfo[] = branches.map((branch) => ({
      name: branch.name,
      sha: branch.commit.sha,
      protected: branch.protected,
      isDefault: branch.name === defaultBranch,
    }));

    // Sort branches with default branch first, then alphabetically
    transformedBranches.sort((a, b) => {
      if (a.isDefault) {
        return -1;
      }

      if (b.isDefault) {
        return 1;
      }

      return a.name.localeCompare(b.name);
    });

    return Response.json({
      branches: transformedBranches,
      defaultBranch,
      total: transformedBranches.length,
    });
  } catch (error) {
    console.error('Failed to fetch GitHub branches:', error);

    if (error instanceof Error) {
      if (error.message.includes('fetch')) {
        return Response.json(
          {
            error: 'Failed to connect to GitHub. Please check your network connection.',
          },
          { status: 503 },
        );
      }

      return Response.json(
        {
          error: `Failed to fetch branches: ${error.message}`,
        },
        { status: 500 },
      );
    }

    return Response.json(
      {
        error: 'An unexpected error occurred while fetching branches',
      },
      { status: 500 },
    );
  }
}

export const loader = withAuthenticatedApi(githubBranchesLoader, {
  allowedMethods: ['GET'],
  authSource: 'cookie',
});
export const action = withAuthenticatedApi(githubBranchesLoader, {
  allowedMethods: ['POST'],
  authSource: 'cookie',
});
