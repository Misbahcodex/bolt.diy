import { useState } from 'react';
import { toast } from 'react-toastify';
import { buildProjectForDeploy, collectDeploySourceFiles } from './deployProjectHelpers';
import { getLocalStorage } from '~/lib/persistence/localStorage';
import { workbenchStore } from '~/lib/stores/workbench';

export function useGitHubDeploy() {
  const [isDeploying, setIsDeploying] = useState(false);

  const handleGitHubDeploy = async () => {
    try {
      setIsDeploying(true);

      const { container, deployArtifact, projectTitle } = await buildProjectForDeploy({
        source: 'github',
        deploymentId: 'deploy-github-project',
        title: 'GitHub Deployment',
      });

      const sourceBundle = await collectDeploySourceFiles(container);

      const fileContents: Record<string, string> = {
        ...sourceBundle.files,
        ...sourceBundle.binaryFiles,
      };

      deployArtifact.runner.handleDeployAction('deploying', 'complete', {
        source: 'github',
      });

      return {
        success: true,
        files: fileContents,
        projectName: projectTitle || workbenchStore.firstArtifact?.title || 'orix-project',
      };
    } catch (err) {
      console.error('GitHub deploy error:', err);
      toast.error(err instanceof Error ? err.message : 'GitHub deployment preparation failed');

      return false;
    } finally {
      setIsDeploying(false);
    }
  };

  return {
    isDeploying,
    handleGitHubDeploy,
    isConnected: !!getLocalStorage('github_connection')?.user,
  };
}
