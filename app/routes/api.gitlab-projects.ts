import { z } from 'zod';
import { readValidatedJsonBody } from '~/lib/.server/api/proxy-helpers';
import { withAuthenticatedApi } from '~/lib/.server/auth/guard';
import { validatePublicHttpUrl } from '~/lib/services/webTools.server';
import type { GitLabProjectInfo } from '~/types/GitLab';

const gitlabProjectsBodySchema = z.object({
  token: z.string().trim().min(1).max(4096),
  gitlabUrl: z.string().trim().min(1).max(512).optional().default('https://gitlab.com'),
});

interface GitLabProject {
  id: number;
  name: string;
  path_with_namespace: string;
  description: string;
  web_url: string;
  http_url_to_repo: string;
  star_count: number;
  forks_count: number;
  updated_at: string;
  default_branch: string;
  visibility: string;
}

async function gitlabProjectsLoader({ request }: { request: Request }) {
  try {
    const parsed = await readValidatedJsonBody(request, gitlabProjectsBodySchema, {
      invalidMessage: 'Invalid GitLab projects request',
    });

    if (!parsed.ok) {
      return parsed.response;
    }

    const { token, gitlabUrl } = parsed.data;

    let safeGitlabUrl: string;

    try {
      const parsedGitlabUrl = validatePublicHttpUrl(String(gitlabUrl));

      if (parsedGitlabUrl.protocol !== 'https:') {
        throw new Error('GitLab URL must use HTTPS');
      }

      safeGitlabUrl = parsedGitlabUrl.origin;
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : 'Invalid GitLab URL' }, { status: 400 });
    }

    // Fetch user's projects from GitLab API
    const url = `${safeGitlabUrl}/api/v4/projects?membership=true&per_page=100&order_by=updated_at&sort=desc`;

    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'User-Agent': 'bolt.diy-app',
      },
    });

    if (!response.ok) {
      if (response.status === 401) {
        return Response.json({ error: 'Invalid GitLab token' }, { status: 401 });
      }

      const errorText = await response.text().catch(() => 'Unknown error');
      console.error('GitLab API error:', response.status, errorText);

      return Response.json(
        {
          error: `GitLab API error: ${response.status}`,
        },
        { status: response.status },
      );
    }

    const projects: GitLabProject[] = await response.json();

    // Transform to our GitLabProjectInfo format
    const transformedProjects: GitLabProjectInfo[] = projects.map((project) => ({
      id: project.id,
      name: project.name,
      path_with_namespace: project.path_with_namespace,
      description: project.description || '',
      http_url_to_repo: project.http_url_to_repo,
      star_count: project.star_count,
      forks_count: project.forks_count,
      updated_at: project.updated_at,
      default_branch: project.default_branch,
      visibility: project.visibility,
    }));

    return Response.json({
      projects: transformedProjects,
      total: transformedProjects.length,
    });
  } catch (error) {
    console.error('Failed to fetch GitLab projects:', error);

    if (error instanceof Error) {
      if (error.message.includes('fetch')) {
        return Response.json(
          {
            error: 'Failed to connect to GitLab. Please check your network connection.',
          },
          { status: 503 },
        );
      }

      return Response.json(
        {
          error: `Failed to fetch projects: ${error.message}`,
        },
        { status: 500 },
      );
    }

    return Response.json(
      {
        error: 'An unexpected error occurred while fetching projects',
      },
      { status: 500 },
    );
  }
}

export const action = withAuthenticatedApi(gitlabProjectsLoader, {
  allowedMethods: ['POST'],
  authSource: 'cookie',
});
