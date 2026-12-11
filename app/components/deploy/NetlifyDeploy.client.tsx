import { useStore } from '@nanostores/react';
import { useState } from 'react';
import { toast } from 'react-toastify';
import { buildProjectForDeploy, collectDeployBuildFiles, resolveActiveProjectChatId } from './deployProjectHelpers';
import { chatId } from '~/lib/persistence/useChatHistory';
import { netlifyConnection } from '~/lib/stores/netlify';

export function useNetlifyDeploy() {
  const [isDeploying, setIsDeploying] = useState(false);
  const netlifyConn = useStore(netlifyConnection);
  const currentChatId = useStore(chatId);

  const handleNetlifyDeploy = async () => {
    const activeConnection = netlifyConnection.get();

    if (!activeConnection.user || !activeConnection.token) {
      toast.error('Please connect to Netlify first in the settings tab!');
      return false;
    }

    const activeChatId = resolveActiveProjectChatId(currentChatId);

    try {
      setIsDeploying(true);

      const { container, deployArtifact, buildDir } = await buildProjectForDeploy({
        source: 'netlify',
        deploymentId: 'deploy-artifact',
        title: 'Netlify Deployment',
      });

      const buildFiles = await collectDeployBuildFiles(container, buildDir);
      const existingSiteId = localStorage.getItem(`netlify-site-${activeChatId}`);

      const response = await fetch('/api/netlify-deploy', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          siteId: existingSiteId || undefined,
          files: buildFiles.files,
          ...(Object.keys(buildFiles.binaryFiles).length > 0 ? { binaryFiles: buildFiles.binaryFiles } : {}),
          token: activeConnection.token,
          chatId: activeChatId,
        }),
      });

      const data = (await response.json()) as any;

      if (!response.ok || !data.deploy || !data.site) {
        console.error('Invalid deploy response:', data);

        // Notify that deployment failed
        deployArtifact.runner.handleDeployAction('deploying', 'failed', {
          error: data.error || 'Invalid deployment response',
          source: 'netlify',
        });
        throw new Error(data.error || 'Invalid deployment response');
      }

      if (data.site) {
        localStorage.setItem(`netlify-site-${activeChatId}`, data.site.id);
      }

      let finalDeployUrl = data.deploy.url || data.site.url;

      if (data.status !== 'ready') {
        const maxAttempts = 60;

        let attempts = 0;
        let deploymentStatus: { state?: string; url?: string; ssl_url?: string; error_message?: string } | undefined;

        while (attempts < maxAttempts) {
          const queryParams = new URLSearchParams({
            siteId: String(data.site.id),
            deployId: String(data.deploy.id),
          });
          const statusResponse = await fetch(`/api/netlify-deploy?${queryParams.toString()}`, {
            headers: {
              Authorization: `Bearer ${activeConnection.token}`,
            },
          });

          const statusPayload = (await statusResponse.json().catch(() => ({}))) as {
            error?: string;
            deploy?: { state?: string; url?: string; ssl_url?: string; error_message?: string };
          };

          if (!statusResponse.ok) {
            deployArtifact.runner.handleDeployAction('deploying', 'failed', {
              error: statusPayload.error || 'Failed to check Netlify deployment status',
              source: 'netlify',
            });
            throw new Error(statusPayload.error || 'Failed to check Netlify deployment status');
          }

          deploymentStatus = statusPayload.deploy;

          if (deploymentStatus?.state === 'ready' || deploymentStatus?.state === 'uploaded') {
            finalDeployUrl = deploymentStatus.ssl_url || deploymentStatus.url || finalDeployUrl;
            break;
          }

          if (deploymentStatus?.state === 'error') {
            deployArtifact.runner.handleDeployAction('deploying', 'failed', {
              error: 'Deployment failed: ' + (deploymentStatus.error_message || 'Unknown error'),
              source: 'netlify',
            });
            throw new Error('Deployment failed: ' + (deploymentStatus.error_message || 'Unknown error'));
          }

          attempts++;
          await new Promise((resolve) => setTimeout(resolve, 2000));
        }

        if (attempts >= maxAttempts) {
          deployArtifact.runner.handleDeployAction('deploying', 'failed', {
            error: 'Deployment timed out',
            source: 'netlify',
          });
          throw new Error('Deployment timed out');
        }
      }

      // Notify that deployment completed successfully
      deployArtifact.runner.handleDeployAction('complete', 'complete', {
        url: finalDeployUrl,
        source: 'netlify',
      });

      // Show success toast notification
      toast.success(`🚀 Netlify deployment completed successfully!`);

      return true;
    } catch (error) {
      console.error('Deploy error:', error);
      toast.error(error instanceof Error ? error.message : 'Deployment failed');

      return false;
    } finally {
      setIsDeploying(false);
    }
  };

  return {
    isDeploying,
    handleNetlifyDeploy,
    isConnected: !!netlifyConn.user,
  };
}
