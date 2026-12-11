import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { z } from 'zod';
import { extractBearerToken, readValidatedJsonBody } from '~/lib/.server/api/proxy-helpers';
import { withAuthenticatedApi } from '~/lib/.server/auth/guard';
import type { VercelProjectInfo } from '~/types/vercel';

const VERCEL_WAIT_CAP_MS = 24_000;
const VERCEL_POLL_INTERVAL_MS = 2_000;
const VERCEL_DEPLOY_MAX_BODY_BYTES = 10 * 1024 * 1024;

const vercelStatusSchema = z.object({
  action: z.literal('status'),
  projectId: z.string().trim().min(1).max(200).optional(),
  deploymentId: z.string().trim().min(1).max(200),
  token: z.string().trim().min(1).optional(),
});

const vercelDeployBodySchema = z.object({
  action: z.literal('deploy').optional(),
  projectId: z.string().trim().min(1).max(200).optional(),
  files: z.record(z.string(), z.string()),
  binaryFiles: z.record(z.string(), z.string()).optional(),
  sourceFiles: z.record(z.string(), z.string()).optional(),
  chatId: z.string().trim().min(1).max(128),
  framework: z.string().trim().min(1).max(64).optional(),
  token: z.string().trim().min(1).optional(),
});

function sanitizeVercelProjectName(chatId: string): string {
  const safeChatId =
    chatId
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^[.-]+|[.-]+$/g, '')
      .slice(0, 60) || 'app';

  return `orix-${safeChatId}-${Date.now()}`.slice(0, 100);
}

const vercelActionRequestSchema = z.union([vercelStatusSchema, vercelDeployBodySchema]);

function mapVercelStatus(state?: string): 'ready' | 'error' | 'pending' {
  if (state === 'READY') {
    return 'ready';
  }

  if (state === 'ERROR' || state === 'CANCELED') {
    return 'error';
  }

  return 'pending';
}

async function fetchVercelDeploymentStatus(options: {
  token: string;
  projectId?: string;
  deploymentId?: string;
}): Promise<Response> {
  const { token, projectId, deploymentId } = options;

  let projectPayload: { id: string; name: string; url: string } | undefined;

  if (projectId) {
    const projectResponse = await fetch(`https://api.vercel.com/v9/projects/${encodeURIComponent(projectId)}`, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

    if (!projectResponse.ok) {
      return Response.json({ error: 'Failed to fetch project' }, { status: 400 });
    }

    const projectData = (await projectResponse.json()) as { id: string; name: string };
    projectPayload = {
      id: projectData.id,
      name: projectData.name,
      url: `https://${projectData.name}.vercel.app`,
    };
  }

  if (deploymentId) {
    const depResponse = await fetch(`https://api.vercel.com/v13/deployments/${encodeURIComponent(deploymentId)}`, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

    if (!depResponse.ok) {
      return Response.json({ error: 'Failed to fetch deployment' }, { status: 400 });
    }

    const depData = (await depResponse.json()) as { id?: string; readyState?: string; state?: string; url?: string };
    const state = depData.readyState || depData.state || 'BUILDING';
    const status = mapVercelStatus(state);

    return Response.json({
      status,
      deploymentId: depData.id || deploymentId,
      projectId: projectPayload?.id || projectId,
      project: projectPayload,
      deploy: {
        id: depData.id || deploymentId,
        state,
        url: depData.url ? `https://${depData.url}` : projectPayload?.url,
      },
    });
  }

  if (!projectPayload) {
    return Response.json({ error: 'Missing projectId or deploymentId' }, { status: 400 });
  }

  const deploymentsResponse = await fetch(
    `https://api.vercel.com/v6/deployments?projectId=${encodeURIComponent(projectPayload.id)}&limit=1`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  );

  if (!deploymentsResponse.ok) {
    return Response.json({ error: 'Failed to fetch deployments' }, { status: 400 });
  }

  const deploymentsData = (await deploymentsResponse.json()) as {
    deployments?: Array<{ id: string; state?: string; url?: string }>;
  };

  const latestDeployment = deploymentsData.deployments?.[0];
  const status = mapVercelStatus(latestDeployment?.state);

  return Response.json({
    status,
    deploymentId: latestDeployment?.id ?? null,
    projectId: projectPayload.id,
    project: projectPayload,
    deploy: latestDeployment
      ? {
          id: latestDeployment.id,
          state: latestDeployment.state,
          url: latestDeployment.url ? `https://${latestDeployment.url}` : projectPayload.url,
        }
      : null,
  });
}

// Function to detect framework from project files
const detectFramework = (files: Record<string, string>): string => {
  // Check for package.json first
  const packageJson = files['package.json'];

  if (packageJson) {
    try {
      const pkg = JSON.parse(packageJson);
      const dependencies = { ...pkg.dependencies, ...pkg.devDependencies };

      // Check for specific frameworks
      if (dependencies.next) {
        return 'nextjs';
      }

      if (dependencies.react && dependencies['react-router']) {
        return 'remix';
      }

      if (dependencies.react && dependencies.vite) {
        return 'vite';
      }

      if (dependencies.react && dependencies['@vitejs/plugin-react']) {
        return 'vite';
      }

      if (dependencies.react && dependencies['@nuxt/react']) {
        return 'nuxt';
      }

      if (dependencies.react && dependencies['@qwik-city/qwik']) {
        return 'qwik';
      }

      if (dependencies.react && dependencies['@sveltejs/kit']) {
        return 'sveltekit';
      }

      if (dependencies.react && dependencies.astro) {
        return 'astro';
      }

      if (dependencies.react && dependencies['@angular/core']) {
        return 'angular';
      }

      if (dependencies.react && dependencies.vue) {
        return 'vue';
      }

      if (dependencies.react && dependencies['@expo/react-native']) {
        return 'expo';
      }

      if (dependencies.react && dependencies['react-native']) {
        return 'react-native';
      }

      // Generic React app
      if (dependencies.react) {
        return 'react';
      }

      // Check for other frameworks
      if (dependencies['@angular/core']) {
        return 'angular';
      }

      if (dependencies.vue) {
        return 'vue';
      }

      if (dependencies['@sveltejs/kit']) {
        return 'sveltekit';
      }

      if (dependencies.astro) {
        return 'astro';
      }

      if (dependencies['@nuxt/core']) {
        return 'nuxt';
      }

      if (dependencies['@qwik-city/qwik']) {
        return 'qwik';
      }

      if (dependencies['@expo/react-native']) {
        return 'expo';
      }

      if (dependencies['react-native']) {
        return 'react-native';
      }

      // Check for build tools
      if (dependencies.vite) {
        return 'vite';
      }

      if (dependencies.webpack) {
        return 'webpack';
      }

      if (dependencies.parcel) {
        return 'parcel';
      }

      if (dependencies.rollup) {
        return 'rollup';
      }

      // Default to Node.js if package.json exists
      return 'nodejs';
    } catch (error) {
      console.error('Error parsing package.json:', error);
    }
  }

  // Check for other framework indicators
  if (files['next.config.js'] || files['next.config.ts']) {
    return 'nextjs';
  }

  if (files['remix.config.js'] || files['remix.config.ts']) {
    return 'remix';
  }

  if (files['vite.config.js'] || files['vite.config.ts']) {
    return 'vite';
  }

  if (files['nuxt.config.js'] || files['nuxt.config.ts']) {
    return 'nuxt';
  }

  if (files['svelte.config.js'] || files['svelte.config.ts']) {
    return 'sveltekit';
  }

  if (files['astro.config.js'] || files['astro.config.ts']) {
    return 'astro';
  }

  if (files['angular.json']) {
    return 'angular';
  }

  if (files['vue.config.js'] || files['vue.config.ts']) {
    return 'vue';
  }

  if (files['app.json'] && files['app.json'].includes('expo')) {
    return 'expo';
  }

  if (files['app.json'] && files['app.json'].includes('react-native')) {
    return 'react-native';
  }

  // Check for static site indicators
  if (files['index.html']) {
    return 'static';
  }

  // Default to unknown
  return 'other';
};

// Add loader function to handle GET requests
async function vercelDeployLoader({ request }: LoaderFunctionArgs) {
  const url = new URL(request.url);

  if (url.searchParams.has('token')) {
    return Response.json({ error: 'Token must not be sent in query string' }, { status: 400 });
  }

  const projectId = url.searchParams.get('projectId')?.trim() || undefined;
  const deploymentId = url.searchParams.get('deploymentId')?.trim() || undefined;
  const token = extractBearerToken(request);

  if (!token) {
    return Response.json({ error: 'Not connected to Vercel' }, { status: 401 });
  }

  if (!projectId && !deploymentId) {
    return Response.json({ error: 'Missing projectId or deploymentId' }, { status: 400 });
  }

  try {
    return await fetchVercelDeploymentStatus({ token, projectId, deploymentId });
  } catch (error) {
    console.error('Error fetching Vercel deployment:', error);
    return Response.json({ error: 'Failed to fetch deployment' }, { status: 500 });
  }
}

// Existing action function for POST requests
async function vercelDeployAction({ request }: ActionFunctionArgs) {
  const parsed = await readValidatedJsonBody(request, vercelActionRequestSchema, {
    maxBytes: VERCEL_DEPLOY_MAX_BODY_BYTES,
    invalidMessage: 'Invalid Vercel deploy request',
  });

  if (!parsed.ok) {
    return parsed.response;
  }

  try {
    const token = parsed.data.token || extractBearerToken(request);

    if (!token) {
      return Response.json({ error: 'Not connected to Vercel' }, { status: 401 });
    }

    if (parsed.data.action === 'status') {
      return await fetchVercelDeploymentStatus({
        token,
        projectId: parsed.data.projectId,
        deploymentId: parsed.data.deploymentId,
      });
    }

    const { projectId, files, binaryFiles, sourceFiles, chatId, framework } = parsed.data;

    let targetProjectId = projectId;
    let projectInfo: VercelProjectInfo | undefined;

    // Detect framework from the source files if not provided
    let detectedFramework = framework;

    if (!detectedFramework && sourceFiles) {
      detectedFramework = detectFramework(sourceFiles);
      console.log('Detected framework from source files:', detectedFramework);
    }

    // If no projectId provided, create a new project
    if (!targetProjectId) {
      const projectName = sanitizeVercelProjectName(chatId);

      const createProjectResponse = await fetch('https://api.vercel.com/v9/projects', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: projectName,
          framework: detectedFramework || null,
        }),
      });

      if (!createProjectResponse.ok) {
        const errorData = (await createProjectResponse.json()) as any;
        return Response.json(
          { error: `Failed to create project: ${errorData.error?.message || 'Unknown error'}` },
          { status: 400 },
        );
      }

      const newProject = (await createProjectResponse.json()) as any;
      targetProjectId = newProject.id;
      projectInfo = {
        id: newProject.id,
        name: newProject.name,
        url: `https://${newProject.name}.vercel.app`,
        chatId,
      };
    } else {
      // Get existing project info
      const projectResponse = await fetch(`https://api.vercel.com/v9/projects/${encodeURIComponent(targetProjectId)}`, {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });

      if (projectResponse.ok) {
        const existingProject = (await projectResponse.json()) as any;
        projectInfo = {
          id: existingProject.id,
          name: existingProject.name,
          url: `https://${existingProject.name}.vercel.app`,
          chatId,
        };
      } else {
        // If project doesn't exist, create a new one
        const projectName = sanitizeVercelProjectName(chatId);

        const createProjectResponse = await fetch('https://api.vercel.com/v9/projects', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            name: projectName,
            framework: detectedFramework || null,
          }),
        });

        if (!createProjectResponse.ok) {
          const errorData = (await createProjectResponse.json()) as any;
          return Response.json(
            { error: `Failed to create project: ${errorData.error?.message || 'Unknown error'}` },
            { status: 400 },
          );
        }

        const newProject = (await createProjectResponse.json()) as any;
        targetProjectId = newProject.id;
        projectInfo = {
          id: newProject.id,
          name: newProject.name,
          url: `https://${newProject.name}.vercel.app`,
          chatId,
        };
      }
    }

    // Prepare files for deployment
    const deploymentFiles = [];

    /*
     * For frameworks that need to build on Vercel, include source files
     * For static sites, only include build output
     */
    const shouldIncludeSourceFiles =
      detectedFramework &&
      ['nextjs', 'react', 'vite', 'remix', 'nuxt', 'sveltekit', 'astro', 'vue', 'angular'].includes(detectedFramework);

    if (shouldIncludeSourceFiles && sourceFiles) {
      // Include source files for frameworks that need to build
      for (const [filePath, content] of Object.entries(sourceFiles)) {
        // Ensure file path doesn't start with a slash for Vercel
        const normalizedPath = filePath.startsWith('/') ? filePath.substring(1) : filePath;
        deploymentFiles.push({
          file: normalizedPath,
          data: content,
        });
      }
    } else {
      // For static sites, only include build output
      for (const [filePath, content] of Object.entries(files)) {
        // Ensure file path doesn't start with a slash for Vercel
        const normalizedPath = filePath.startsWith('/') ? filePath.substring(1) : filePath;
        deploymentFiles.push({
          file: normalizedPath,
          data: content,
        });
      }
    }

    if (binaryFiles) {
      for (const [filePath, base64Content] of Object.entries(binaryFiles)) {
        const normalizedPath = filePath.startsWith('/') ? filePath.substring(1) : filePath;
        deploymentFiles.push({
          file: normalizedPath,
          data: base64Content,
          encoding: 'base64',
        });
      }
    }

    // Create deployment configuration based on framework
    const deploymentConfig: any = {
      name: projectInfo.name,
      project: targetProjectId,
      target: 'production',
      files: deploymentFiles,
    };

    // Add framework-specific configuration
    if (detectedFramework === 'nextjs') {
      deploymentConfig.buildCommand = 'npm run build';
      deploymentConfig.outputDirectory = '.next';
    } else if (detectedFramework === 'react' || detectedFramework === 'vite') {
      deploymentConfig.buildCommand = 'npm run build';
      deploymentConfig.outputDirectory = 'dist';
    } else if (detectedFramework === 'remix') {
      deploymentConfig.buildCommand = 'npm run build';
      deploymentConfig.outputDirectory = 'public';
    } else if (detectedFramework === 'nuxt') {
      deploymentConfig.buildCommand = 'npm run build';
      deploymentConfig.outputDirectory = '.output';
    } else if (detectedFramework === 'sveltekit') {
      deploymentConfig.buildCommand = 'npm run build';
      deploymentConfig.outputDirectory = 'build';
    } else if (detectedFramework === 'astro') {
      deploymentConfig.buildCommand = 'npm run build';
      deploymentConfig.outputDirectory = 'dist';
    } else if (detectedFramework === 'vue') {
      deploymentConfig.buildCommand = 'npm run build';
      deploymentConfig.outputDirectory = 'dist';
    } else if (detectedFramework === 'angular') {
      deploymentConfig.buildCommand = 'npm run build';
      deploymentConfig.outputDirectory = 'dist';
    } else {
      // For static sites, no build command needed
      deploymentConfig.routes = [{ src: '/(.*)', dest: '/$1' }];
    }

    // Create a new deployment
    const deployResponse = await fetch(`https://api.vercel.com/v13/deployments`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(deploymentConfig),
    });

    if (!deployResponse.ok) {
      const errorData = (await deployResponse.json()) as any;
      return Response.json(
        { error: `Failed to create deployment: ${errorData.error?.message || 'Unknown error'}` },
        { status: 400 },
      );
    }

    const deployData = (await deployResponse.json()) as any;

    // Poll for deployment status up to VERCEL_WAIT_CAP_MS (~24s), then return pending for client polling
    const deadline = Date.now() + VERCEL_WAIT_CAP_MS;

    let deploymentUrl = '';
    let deploymentState = 'BUILDING';

    while (Date.now() < deadline) {
      const statusResponse = await fetch(
        `https://api.vercel.com/v13/deployments/${encodeURIComponent(deployData.id)}`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
      );

      if (statusResponse.ok) {
        const status = (await statusResponse.json()) as any;
        deploymentState = status.readyState || status.state || deploymentState;
        deploymentUrl = status.url ? `https://${status.url}` : deploymentUrl;

        if (deploymentState === 'READY' || deploymentState === 'ERROR' || deploymentState === 'CANCELED') {
          break;
        }
      }

      const remainingMs = deadline - Date.now();

      if (remainingMs <= 0) {
        break;
      }

      await new Promise((resolve) => setTimeout(resolve, Math.min(VERCEL_POLL_INTERVAL_MS, remainingMs)));
    }

    if (deploymentState === 'ERROR' || deploymentState === 'CANCELED') {
      return Response.json({ error: 'Deployment failed' }, { status: 500 });
    }

    const status = mapVercelStatus(deploymentState);

    return Response.json({
      success: true,
      status,
      deploymentId: deployData.id,
      projectId: targetProjectId,
      deploy: {
        id: deployData.id,
        state: deploymentState,

        // Return public domain as deploy URL and private domain as fallback.
        url: projectInfo.url || deploymentUrl,
      },
      project: projectInfo,
    });
  } catch (error) {
    console.error('Vercel deploy error:', error);
    return Response.json({ error: 'Deployment failed' }, { status: 500 });
  }
}

export const loader = withAuthenticatedApi(vercelDeployLoader, {
  allowedMethods: ['GET'],
  authSource: 'cookie',
  rateLimit: false,
});

export const action = withAuthenticatedApi(vercelDeployAction, {
  allowedMethods: ['POST'],
  authSource: 'cookie',
  rateLimit: false,
});
