import { useStore } from '@nanostores/react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { useState } from 'react';
import { ProviderTokenDialog } from './ProviderTokenDialog';
import { hasDeployableProjectFiles } from './deployProjectHelpers';
import { NetlifyDeploymentLink } from '~/components/chat/NetlifyDeploymentLink.client';
import { VercelDeploymentLink } from '~/components/chat/VercelDeploymentLink.client';
import { useGitHubDeploy } from '~/components/deploy/GitHubDeploy.client';
import { GitHubDeploymentDialog } from '~/components/deploy/GitHubDeploymentDialog';
import { useGitLabDeploy } from '~/components/deploy/GitLabDeploy.client';
import { GitLabDeploymentDialog } from '~/components/deploy/GitLabDeploymentDialog';
import { useNetlifyDeploy } from '~/components/deploy/NetlifyDeploy.client';
import { useVercelDeploy } from '~/components/deploy/VercelDeploy.client';
import { getLocalStorage } from '~/lib/persistence/localStorage';
import { isGitLabConnected } from '~/lib/stores/gitlabConnection';
import { netlifyConnection } from '~/lib/stores/netlify';
import { streamingState } from '~/lib/stores/streaming';
import { vercelConnection } from '~/lib/stores/vercel';
import { workbenchStore } from '~/lib/stores/workbench';
import { classNames } from '~/utils/classNames';

interface DeployButtonProps {
  onVercelDeploy?: () => Promise<void>;
  onNetlifyDeploy?: () => Promise<void>;
  onGitHubDeploy?: () => Promise<void>;
  onGitLabDeploy?: () => Promise<void>;
  label?: string;
}

export const DeployButton = ({
  onVercelDeploy,
  onNetlifyDeploy,
  onGitHubDeploy,
  onGitLabDeploy,
  label = 'Deploy',
}: DeployButtonProps) => {
  const netlifyConn = useStore(netlifyConnection);
  const vercelConn = useStore(vercelConnection);
  const gitlabIsConnected = useStore(isGitLabConnected);
  const githubIsConnected = !!getLocalStorage('github_connection')?.user;
  const [activePreviewIndex] = useState(0);
  const previews = useStore(workbenchStore.previews);
  const filesMap = useStore(workbenchStore.files);
  const activePreview = previews[activePreviewIndex];

  const canPublishProject =
    Boolean(activePreview) || hasDeployableProjectFiles() || Object.keys(filesMap ?? {}).length > 0;

  const [isDeploying, setIsDeploying] = useState(false);
  const [deployingTo, setDeployingTo] = useState<'netlify' | 'vercel' | 'github' | 'gitlab' | null>(null);
  const [authDialogProvider, setAuthDialogProvider] = useState<'vercel' | 'netlify' | null>(null);
  const isStreaming = useStore(streamingState);
  const { handleVercelDeploy } = useVercelDeploy();
  const { handleNetlifyDeploy } = useNetlifyDeploy();
  const { handleGitHubDeploy } = useGitHubDeploy();
  const { handleGitLabDeploy } = useGitLabDeploy();
  const [showGitHubDeploymentDialog, setShowGitHubDeploymentDialog] = useState(false);
  const [showGitLabDeploymentDialog, setShowGitLabDeploymentDialog] = useState(false);
  const [githubDeploymentFiles, setGithubDeploymentFiles] = useState<Record<string, string> | null>(null);
  const [gitlabDeploymentFiles, setGitlabDeploymentFiles] = useState<Record<string, string> | null>(null);
  const [githubProjectName, setGithubProjectName] = useState('');
  const [gitlabProjectName, setGitlabProjectName] = useState('');

  const handleVercelDeployClick = async (skipAuthPrompt = false) => {
    const liveVercelConn = vercelConnection.get();

    if (!onVercelDeploy && !skipAuthPrompt && (!liveVercelConn.user || !liveVercelConn.token)) {
      setAuthDialogProvider('vercel');
      return;
    }

    setIsDeploying(true);
    setDeployingTo('vercel');

    try {
      if (onVercelDeploy) {
        await onVercelDeploy();
      } else {
        await handleVercelDeploy();
      }
    } finally {
      setIsDeploying(false);
      setDeployingTo(null);
    }
  };

  const handleNetlifyDeployClick = async (skipAuthPrompt = false) => {
    const liveNetlifyConn = netlifyConnection.get();

    if (!onNetlifyDeploy && !skipAuthPrompt && (!liveNetlifyConn.user || !liveNetlifyConn.token)) {
      setAuthDialogProvider('netlify');
      return;
    }

    setIsDeploying(true);
    setDeployingTo('netlify');

    try {
      if (onNetlifyDeploy) {
        await onNetlifyDeploy();
      } else {
        await handleNetlifyDeploy();
      }
    } finally {
      setIsDeploying(false);
      setDeployingTo(null);
    }
  };

  const handleGitHubDeployClick = async () => {
    if (onGitHubDeploy) {
      setIsDeploying(true);
      setDeployingTo('github');

      try {
        await onGitHubDeploy();
      } finally {
        setIsDeploying(false);
        setDeployingTo(null);
      }

      return;
    }

    const connection = getLocalStorage('github_connection');

    if (!connection?.token || !connection?.user) {
      setGithubDeploymentFiles({});
      setGithubProjectName(workbenchStore.firstArtifact?.title || 'orix-project');
      setShowGitHubDeploymentDialog(true);

      return;
    }

    setIsDeploying(true);
    setDeployingTo('github');

    try {
      const result = await handleGitHubDeploy();

      if (result && result.success && result.files) {
        setGithubDeploymentFiles(result.files);
        setGithubProjectName(result.projectName);
        setShowGitHubDeploymentDialog(true);
      }
    } finally {
      setIsDeploying(false);
      setDeployingTo(null);
    }
  };

  const handleGitLabDeployClick = async () => {
    if (onGitLabDeploy) {
      setIsDeploying(true);
      setDeployingTo('gitlab');

      try {
        await onGitLabDeploy();
      } finally {
        setIsDeploying(false);
        setDeployingTo(null);
      }

      return;
    }

    const connection = getLocalStorage('gitlab_connection');

    if (!connection?.token || !connection?.user) {
      setGitlabDeploymentFiles({});
      setGitlabProjectName(workbenchStore.firstArtifact?.title || 'orix-project');
      setShowGitLabDeploymentDialog(true);

      return;
    }

    setIsDeploying(true);
    setDeployingTo('gitlab');

    try {
      const result = await handleGitLabDeploy();

      if (result && result.success && result.files) {
        setGitlabDeploymentFiles(result.files);
        setGitlabProjectName(result.projectName);
        setShowGitLabDeploymentDialog(true);
      }
    } finally {
      setIsDeploying(false);
      setDeployingTo(null);
    }
  };

  return (
    <>
      <div className="flex items-center text-xs">
        <DropdownMenu.Root>
          <DropdownMenu.Trigger
            disabled={isDeploying || !canPublishProject || isStreaming}
            className="rounded-[var(--orix-radius-control)] items-center justify-center [&:is(:disabled,.disabled)]:cursor-not-allowed [&:is(:disabled,.disabled)]:opacity-50 px-3 py-1.5 text-xs font-semibold bg-[var(--orix-accent)] hover:bg-[var(--orix-accent-hover)] text-[var(--orix-on-accent)] transition-colors shadow-[var(--orix-shadow-sm)] flex items-center gap-1.5 border border-transparent focus-visible:outline-none focus-visible:shadow-[var(--orix-focus-ring)]"
          >
            {isDeploying ? `Publishing to ${deployingTo}...` : label}
            <span className={classNames('i-ph:caret-down text-xs transition-transform')} />
          </DropdownMenu.Trigger>
          <DropdownMenu.Content
            className={classNames(
              'z-[250]',
              'bg-bolt-elements-background-depth-2',
              'rounded-lg shadow-lg',
              'border border-bolt-elements-borderColor',
              'animate-in fade-in-0 zoom-in-95',
              'py-1',
            )}
            sideOffset={5}
            align="end"
          >
            <DropdownMenu.Item
              className={classNames(
                'cursor-pointer flex items-center w-full px-4 py-2 text-sm text-bolt-elements-textPrimary hover:bg-bolt-elements-item-backgroundActive gap-2 rounded-md group relative',
                {
                  'opacity-60 cursor-not-allowed': isDeploying || !canPublishProject,
                },
              )}
              disabled={isDeploying || !canPublishProject}
              onClick={() => void handleNetlifyDeployClick()}
            >
              <img
                className="w-5 h-5"
                height="24"
                width="24"
                crossOrigin="anonymous"
                src="https://cdn.simpleicons.org/netlify"
              />
              <span className="mx-auto">{!netlifyConn.user ? 'Connect & Deploy to Netlify' : 'Deploy to Netlify'}</span>
              {netlifyConn.user && <NetlifyDeploymentLink />}
            </DropdownMenu.Item>

            <DropdownMenu.Item
              className={classNames(
                'cursor-pointer flex items-center w-full px-4 py-2 text-sm text-bolt-elements-textPrimary hover:bg-bolt-elements-item-backgroundActive gap-2 rounded-md group relative',
                {
                  'opacity-60 cursor-not-allowed': isDeploying || !canPublishProject,
                },
              )}
              disabled={isDeploying || !canPublishProject}
              onClick={() => void handleVercelDeployClick()}
            >
              <img
                className="w-5 h-5 bg-black p-1 rounded"
                height="24"
                width="24"
                crossOrigin="anonymous"
                src="https://cdn.simpleicons.org/vercel/white"
                alt="vercel"
              />
              <span className="mx-auto">{!vercelConn.user ? 'Connect & Deploy to Vercel' : 'Deploy to Vercel'}</span>
              {vercelConn.user && <VercelDeploymentLink />}
            </DropdownMenu.Item>

            <DropdownMenu.Item
              className={classNames(
                'cursor-pointer flex items-center w-full px-4 py-2 text-sm text-bolt-elements-textPrimary hover:bg-bolt-elements-item-backgroundActive gap-2 rounded-md group relative',
                {
                  'opacity-60 cursor-not-allowed': isDeploying || !canPublishProject,
                },
              )}
              disabled={isDeploying || !canPublishProject}
              onClick={() => void handleGitHubDeployClick()}
            >
              <img
                className="w-5 h-5"
                height="24"
                width="24"
                crossOrigin="anonymous"
                src="https://cdn.simpleicons.org/github"
                alt="github"
              />
              <span className="mx-auto">{!githubIsConnected ? 'Connect & Deploy to GitHub' : 'Deploy to GitHub'}</span>
            </DropdownMenu.Item>

            <DropdownMenu.Item
              className={classNames(
                'cursor-pointer flex items-center w-full px-4 py-2 text-sm text-bolt-elements-textPrimary hover:bg-bolt-elements-item-backgroundActive gap-2 rounded-md group relative',
                {
                  'opacity-60 cursor-not-allowed': isDeploying || !canPublishProject,
                },
              )}
              disabled={isDeploying || !canPublishProject}
              onClick={() => void handleGitLabDeployClick()}
            >
              <img
                className="w-5 h-5"
                height="24"
                width="24"
                crossOrigin="anonymous"
                src="https://cdn.simpleicons.org/gitlab"
                alt="gitlab"
              />
              <span className="mx-auto">{!gitlabIsConnected ? 'Connect & Deploy to GitLab' : 'Deploy to GitLab'}</span>
            </DropdownMenu.Item>

            <DropdownMenu.Item
              disabled
              className="flex items-center w-full rounded-md px-4 py-2 text-sm text-bolt-elements-textTertiary gap-2 opacity-60 cursor-not-allowed"
            >
              <img
                className="w-5 h-5"
                height="24"
                width="24"
                crossOrigin="anonymous"
                src="https://cdn.simpleicons.org/cloudflare"
                alt="cloudflare"
              />
              <span className="mx-auto">Cloudflare Workers (Manual Wrangler Deploy Only)</span>
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      </div>

      {/* GitHub Deployment Dialog */}
      {showGitHubDeploymentDialog && githubDeploymentFiles && (
        <GitHubDeploymentDialog
          isOpen={showGitHubDeploymentDialog}
          onClose={() => setShowGitHubDeploymentDialog(false)}
          projectName={githubProjectName}
          files={githubDeploymentFiles}
          onPrepareFiles={async () => {
            const result = await handleGitHubDeploy();

            if (result && result.success && result.files) {
              setGithubDeploymentFiles(result.files);
              return result.files;
            }

            return null;
          }}
        />
      )}

      {/* GitLab Deployment Dialog */}
      {showGitLabDeploymentDialog && gitlabDeploymentFiles && (
        <GitLabDeploymentDialog
          isOpen={showGitLabDeploymentDialog}
          onClose={() => setShowGitLabDeploymentDialog(false)}
          projectName={gitlabProjectName}
          files={gitlabDeploymentFiles}
          onPrepareFiles={async () => {
            const result = await handleGitLabDeploy();

            if (result && result.success && result.files) {
              setGitlabDeploymentFiles(result.files);
              return result.files;
            }

            return null;
          }}
        />
      )}

      <ProviderTokenDialog
        provider={authDialogProvider}
        onClose={() => setAuthDialogProvider(null)}
        onConnected={(provider) =>
          provider === 'vercel' ? handleVercelDeployClick(true) : handleNetlifyDeployClick(true)
        }
      />
    </>
  );
};
