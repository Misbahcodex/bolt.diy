import crypto from 'node:crypto';
import type { ActionFunctionArgs } from 'react-router';
import { z } from 'zod';
import { extractBearerToken, readValidatedJsonBody } from '~/lib/.server/api/proxy-helpers';
import { withAuthenticatedApi } from '~/lib/.server/auth/guard';
import type { NetlifySiteInfo } from '~/types/netlify';

const NETLIFY_WAIT_CAP_MS = 24_000;
const NETLIFY_POLL_INTERVAL_MS = 1_000;
const NETLIFY_DEPLOY_MAX_BODY_BYTES = 10 * 1024 * 1024;

const netlifyDeployBodySchema = z.object({
  siteId: z.string().trim().min(1).max(200).optional(),
  files: z.record(z.string(), z.string()),
  chatId: z.string().trim().min(1).max(128),
  token: z.string().trim().min(1).optional(),
});

async function readNetlifyError(response: Response) {
  try {
    const contentType = response.headers.get('content-type') || '';

    if (contentType.includes('application/json')) {
      const data = (await response.json()) as { message?: string; error?: string } | undefined;
      return data?.message || data?.error || JSON.stringify(data);
    }

    const text = await response.text();

    return text;
  } catch {
    return undefined;
  }
}

async function netlifyDeployAction({ request }: ActionFunctionArgs) {
  const parsed = await readValidatedJsonBody(request, netlifyDeployBodySchema, {
    maxBytes: NETLIFY_DEPLOY_MAX_BODY_BYTES,
    invalidMessage: 'Invalid Netlify deploy request',
  });

  if (!parsed.ok) {
    return parsed.response;
  }

  try {
    const { siteId, files, chatId } = parsed.data;
    const token = parsed.data.token || extractBearerToken(request);

    if (!token) {
      return Response.json({ error: 'Not connected to Netlify' }, { status: 401 });
    }

    let targetSiteId = siteId;
    let siteInfo: NetlifySiteInfo | undefined;

    // If no siteId provided, create a new site
    if (!targetSiteId) {
      const siteName = `orix-${chatId}-${Date.now()}`;

      const createSiteResponse = await fetch('https://api.netlify.com/api/v1/sites', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: siteName,
          custom_domain: null,
        }),
      });

      if (!createSiteResponse.ok) {
        const errorDetail = await readNetlifyError(createSiteResponse);
        return Response.json(
          { error: `Failed to create site${errorDetail ? `: ${errorDetail}` : ''}` },
          { status: createSiteResponse.status },
        );
      }

      const newSite = (await createSiteResponse.json()) as any;
      targetSiteId = newSite.id;
      siteInfo = {
        id: newSite.id,
        name: newSite.name,
        url: newSite.url,
        chatId,
      };
    } else {
      // Get existing site info
      if (targetSiteId) {
        const siteResponse = await fetch(`https://api.netlify.com/api/v1/sites/${encodeURIComponent(targetSiteId)}`, {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        });

        if (siteResponse.ok) {
          const existingSite = (await siteResponse.json()) as any;
          siteInfo = {
            id: existingSite.id,
            name: existingSite.name,
            url: existingSite.url,
            chatId,
          };
        } else {
          targetSiteId = undefined;
        }
      }

      // If no siteId provided or site doesn't exist, create a new site
      if (!targetSiteId) {
        const siteName = `orix-${chatId}-${Date.now()}`;

        const createSiteResponse = await fetch('https://api.netlify.com/api/v1/sites', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            name: siteName,
            custom_domain: null,
          }),
        });

        if (!createSiteResponse.ok) {
          const errorDetail = await readNetlifyError(createSiteResponse);
          return Response.json(
            { error: `Failed to create site${errorDetail ? `: ${errorDetail}` : ''}` },
            { status: createSiteResponse.status },
          );
        }

        const newSite = (await createSiteResponse.json()) as any;
        targetSiteId = newSite.id;
        siteInfo = {
          id: newSite.id,
          name: newSite.name,
          url: newSite.url,
          chatId,
        };
      }
    }

    if (!targetSiteId) {
      return Response.json({ error: 'Failed to resolve Netlify site ID' }, { status: 500 });
    }

    // Create file digests
    const fileDigests: Record<string, string> = {};

    for (const [filePath, content] of Object.entries(files)) {
      // Ensure file path starts with a forward slash
      const normalizedPath = filePath.startsWith('/') ? filePath : '/' + filePath;
      const hash = crypto.createHash('sha1').update(content).digest('hex');
      fileDigests[normalizedPath] = hash;
    }

    // Create a new deploy with digests
    const deployResponse = await fetch(
      `https://api.netlify.com/api/v1/sites/${encodeURIComponent(targetSiteId)}/deploys`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          files: fileDigests,
          async: true,
          skip_processing: false,
          draft: false, // Change this to false for production deployments
          function_schedules: [],
          framework: null,
        }),
      },
    );

    if (!deployResponse.ok) {
      const errorDetail = await readNetlifyError(deployResponse);
      return Response.json(
        { error: `Failed to create deployment${errorDetail ? `: ${errorDetail}` : ''}` },
        { status: deployResponse.status },
      );
    }

    const deploy = (await deployResponse.json()) as any;

    const deadline = Date.now() + NETLIFY_WAIT_CAP_MS;

    let filesUploaded = false;
    let latestState = deploy.state as string | undefined;

    // Poll within the ~24s Worker budget until files are uploaded / ready, otherwise return pending for client polling
    while (Date.now() < deadline) {
      const statusResponse = await fetch(
        `https://api.netlify.com/api/v1/sites/${encodeURIComponent(targetSiteId)}/deploys/${encodeURIComponent(deploy.id)}`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
      );

      if (!statusResponse.ok) {
        const errorDetail = await readNetlifyError(statusResponse);
        return Response.json(
          { error: `Failed to check deployment status${errorDetail ? `: ${errorDetail}` : ''}` },
          { status: statusResponse.status },
        );
      }

      const status = (await statusResponse.json()) as any;
      latestState = status.state || latestState;

      if (!filesUploaded && (status.state === 'prepared' || status.state === 'uploaded')) {
        // Upload all files regardless of required array
        for (const [filePath, content] of Object.entries(files)) {
          const normalizedPath = filePath.startsWith('/') ? filePath : '/' + filePath;

          const encodedPath = normalizedPath
            .split('/')
            .map((segment) => encodeURIComponent(segment))
            .join('/');

          let uploadSuccess = false;
          let uploadRetries = 0;

          while (!uploadSuccess && uploadRetries < 3) {
            try {
              const uploadResponse = await fetch(
                `https://api.netlify.com/api/v1/deploys/${encodeURIComponent(deploy.id)}/files${encodedPath}`,
                {
                  method: 'PUT',
                  headers: {
                    Authorization: `Bearer ${token}`,
                    'Content-Type': 'application/octet-stream',
                  },
                  body: content,
                },
              );

              uploadSuccess = uploadResponse.ok;

              if (!uploadSuccess) {
                console.error('Upload failed:', await uploadResponse.text());
                uploadRetries++;
                await new Promise((resolve) => setTimeout(resolve, 2000));
              }
            } catch (error) {
              console.error('Upload error:', error);
              uploadRetries++;
              await new Promise((resolve) => setTimeout(resolve, 2000));
            }
          }

          if (!uploadSuccess) {
            return Response.json({ error: `Failed to upload file ${filePath}` }, { status: 500 });
          }
        }

        filesUploaded = true;
      }

      if (status.state === 'ready') {
        // Only return after files are uploaded
        return Response.json({
          success: true,
          status: 'ready',
          deploy: {
            id: status.id,
            state: status.state,
            url: status.ssl_url || status.url,
          },
          site: siteInfo,
        });
      }

      if (status.state === 'error') {
        return Response.json({ error: status.error_message || 'Deploy preparation failed' }, { status: 500 });
      }

      const remainingMs = deadline - Date.now();

      if (remainingMs <= 0) {
        break;
      }

      await new Promise((resolve) => setTimeout(resolve, Math.min(NETLIFY_POLL_INTERVAL_MS, remainingMs)));
    }

    // Return pending within the server cap so existing client polling can complete smoothly
    return Response.json({
      success: true,
      status: 'pending',
      deploy: {
        id: deploy.id,
        state: latestState || deploy.state,
      },
      site: siteInfo,
    });
  } catch (error) {
    console.error('Deploy error:', error);
    return Response.json({ error: 'Deployment failed' }, { status: 500 });
  }
}

export const action = withAuthenticatedApi(netlifyDeployAction, {
  allowedMethods: ['POST'],
  authSource: 'cookie',
  rateLimit: false,
});
