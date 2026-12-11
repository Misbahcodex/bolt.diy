import { useStore } from '@nanostores/react';
import { useState } from 'react';
import { toast } from 'react-toastify';
import {
  buildProjectForDeploy,
  collectDeployBuildFiles,
  collectDeploySourceFiles,
  resolveActiveProjectChatId,
} from './deployProjectHelpers';
import { chatId } from '~/lib/persistence/useChatHistory';
import { vercelConnection } from '~/lib/stores/vercel';

export function useVercelDeploy() {
  const [isDeploying, setIsDeploying] = useState(false);
  const vercelConn = useStore(vercelConnection);
  const currentChatId = useStore(chatId);

  const handleVercelDeploy = async () => {
    const activeConnection = vercelConnection.get();

    if (!activeConnection.user || !activeConnection.token) {
      toast.error('Please connect to Vercel first in the settings tab!');
      return false;
    }

    const activeChatId = resolveActiveProjectChatId(currentChatId);

    try {
      setIsDeploying(true);

      const { container, deployArtifact, buildDir } = await buildProjectForDeploy({
        source: 'vercel',
        deploymentId: 'deploy-vercel-project',
        title: 'Vercel Deployment',
      });

      const buildFiles = await collectDeployBuildFiles(container, buildDir);
      const sourceBundle = buildDir === '.' ? buildFiles : await collectDeploySourceFiles(container);

      const mergedBinaryFiles = {
        ...buildFiles.binaryFiles,
        ...sourceBundle.binaryFiles,
      };

      const existingProjectId = localStorage.getItem(`vercel-project-${activeChatId}`);

      const response = await fetch('/api/vercel-deploy', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          projectId: existingProjectId || undefined,
          files: buildFiles.files,
          ...(Object.keys(mergedBinaryFiles).length > 0 ? { binaryFiles: mergedBinaryFiles } : {}),
          ...(buildDir === '.' ? {} : { sourceFiles: sourceBundle.files }),
          token: activeConnection.token,
          chatId: activeChatId,
        }),
      });

      const data = (await response.json()) as any;

      if (!response.ok || !data.deploy || !data.project) {
        console.error('Invalid deploy response:', data);

        // Notify that deployment failed
        deployArtifact.runner.handleDeployAction('deploying', 'failed', {
          error: data.error || 'Invalid deployment response',
          source: 'vercel',
        });
        throw new Error(data.error || 'Invalid deployment response');
      }

      if (data.project) {
        localStorage.setItem(`vercel-project-${activeChatId}`, data.project.id);
      }

      let finalDeployUrl = data.deploy.url;
      let finalStatus = data.status ?? (data.deploy.state === 'READY' ? 'ready' : 'pending');

      if (finalStatus === 'pending') {
        const deploymentId = data.deploymentId || data.deploy.id;
        const resolvedProjectId = data.projectId || data.project.id;
        const maxPollAttempts = 60;

        for (let attempt = 0; attempt < maxPollAttempts; attempt++) {
          await new Promise((resolve) => setTimeout(resolve, 2000));

          const queryParams = new URLSearchParams();

          if (resolvedProjectId) {
            queryParams.set('projectId', resolvedProjectId);
          }

          if (deploymentId) {
            queryParams.set('deploymentId', deploymentId);
          }

          const statusResponse = await fetch(`/api/vercel-deploy?${queryParams.toString()}`, {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${activeConnection.token}`,
            },
          });

          const statusData = (await statusResponse.json()) as {
            status?: string;
            error?: string;
            deploy?: { state?: string; url?: string };
            project?: { url?: string };
          };

          if (!statusResponse.ok) {
            deployArtifact.runner.handleDeployAction('deploying', 'failed', {
              error: statusData.error || 'Failed to check Vercel deployment status',
              source: 'vercel',
            });
            throw new Error(statusData.error || 'Failed to check Vercel deployment status');
          }

          const deployState = statusData.deploy?.state;

          if (statusData.status === 'ready' || deployState === 'READY') {
            finalStatus = 'ready';
            finalDeployUrl = statusData.deploy?.url || statusData.project?.url || finalDeployUrl;
            break;
          }

          if (statusData.status === 'error' || deployState === 'ERROR' || deployState === 'CANCELED') {
            deployArtifact.runner.handleDeployAction('deploying', 'failed', {
              error: 'Vercel deployment failed',
              source: 'vercel',
            });
            throw new Error('Vercel deployment failed');
          }
        }

        if (finalStatus !== 'ready') {
          deployArtifact.runner.handleDeployAction('deploying', 'failed', {
            error: 'Vercel deployment timed out',
            source: 'vercel',
          });
          throw new Error('Vercel deployment timed out');
        }
      }

      // Notify that deployment completed successfully
      deployArtifact.runner.handleDeployAction('complete', 'complete', {
        url: finalDeployUrl,
        source: 'vercel',
      });

      // Show success toast notification
      toast.success(`🚀 Vercel deployment completed successfully!`);

      return true;
    } catch (err) {
      console.error('Vercel deploy error:', err);
      toast.error(err instanceof Error ? err.message : 'Vercel deployment failed');

      return false;
    } finally {
      setIsDeploying(false);
    }
  };

  return {
    isDeploying,
    handleVercelDeploy,
    isConnected: !!vercelConn.user,
  };
}
