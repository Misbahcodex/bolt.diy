import { useState } from 'react';
import { toast } from 'react-toastify';
import { buildProjectForDeploy, collectDeploySourceFiles } from './deployProjectHelpers';
import { getLocalStorage } from '~/lib/persistence/localStorage';
import { workbenchStore } from '~/lib/stores/workbench';

export function useGitLabDeploy() {
  const [isDeploying, setIsDeploying] = useState(false);

  const handleGitLabDeploy = async () => {
    try {
      setIsDeploying(true);

      const { container, deployArtifact, projectTitle } = await buildProjectForDeploy({
        source: 'gitlab',
        deploymentId: 'deploy-gitlab-project',
        title: 'GitLab Deployment',
      });

      const sourceBundle = await collectDeploySourceFiles(container);

      const fileContents: Record<string, string> = {
        ...sourceBundle.files,
        ...sourceBundle.binaryFiles,
      };

      deployArtifact.runner.handleDeployAction('deploying', 'complete', {
        source: 'gitlab',
      });

      return {
        success: true,
        files: fileContents,
        projectName: projectTitle || workbenchStore.firstArtifact?.title || 'orix-project',
      };
    } catch (err) {
      console.error('GitLab deploy error:', err);
      toast.error(err instanceof Error ? err.message : 'GitLab deployment preparation failed');

      return false;
    } finally {
      setIsDeploying(false);
    }
  };

  return {
    isDeploying,
    handleGitLabDeploy,
    isConnected: !!getLocalStorage('gitlab_connection')?.user,
  };
}
