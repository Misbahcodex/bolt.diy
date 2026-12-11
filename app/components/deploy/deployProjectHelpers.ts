import { formatBuildFailureOutput } from './deployUtils';
import type { ActionCallbackData } from '~/lib/runtime/message-parser';
import { workbenchStore } from '~/lib/stores/workbench';
import { webcontainer } from '~/lib/webcontainer';
import { path } from '~/utils/path';

export type DeploySource = 'netlify' | 'vercel' | 'github' | 'gitlab';

const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.bmp',
  '.avif',
  '.woff',
  '.woff2',
  '.ttf',
  '.eot',
  '.otf',
  '.pdf',
  '.wasm',
  '.zip',
  '.mp3',
  '.mp4',
  '.webm',
  '.ogg',
]);

const SOURCE_EXCLUDED_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.cache', '.next', 'out']);
const COMMON_OUTPUT_DIRS = ['/dist', '/build', '/out', '/output', '/.next', '/public'];
const MAX_DEPLOY_BINARY_BYTES = 4 * 1024 * 1024;

export function isBinaryAssetPath(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  const dot = lower.lastIndexOf('.');

  return dot >= 0 && BINARY_EXTENSIONS.has(lower.slice(dot));
}

export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;

  let binary = '';

  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }

  return btoa(binary);
}

export function toBase64Utf8(text: string): string {
  return bytesToBase64(new TextEncoder().encode(text));
}

export function sanitizeDeploySlug(value: string, fallback = 'site', maxLength = 63, allowDot = false): string {
  const pattern = allowDot ? /[^a-z0-9._-]+/g : /[^a-z0-9-]+/g;

  const cleaned = value
    .toLowerCase()
    .replace(pattern, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, maxLength)
    .replace(/[.-]+$/g, '');

  return cleaned || fallback;
}

async function readPackageJsonInfo(
  container: Awaited<typeof webcontainer>,
): Promise<{ parsed: boolean; hasBuildScript: boolean }> {
  for (const candidate of ['package.json', '/home/project/package.json']) {
    try {
      const raw = await container.fs.readFile(candidate, 'utf-8');
      const parsedJson = JSON.parse(raw) as { scripts?: Record<string, unknown> };

      return {
        parsed: true,
        hasBuildScript: typeof parsedJson?.scripts?.build === 'string' && parsedJson.scripts.build.trim().length > 0,
      };
    } catch {
      continue;
    }
  }

  return { parsed: false, hasBuildScript: false };
}

async function resolveFirstExistingDir(
  container: Awaited<typeof webcontainer>,
  candidates: string[],
): Promise<string | null> {
  for (const dir of candidates) {
    if (!dir) {
      continue;
    }

    try {
      await container.fs.readdir(dir);
      return dir;
    } catch {
      continue;
    }
  }

  return null;
}

export async function buildProjectForDeploy(options: {
  source: DeploySource;
  deploymentId: string;
  title: string;
  skipBuildIfStatic?: boolean;
}) {
  const container = await webcontainer;
  const artifact = workbenchStore.firstArtifact;

  workbenchStore.addArtifact({
    id: options.deploymentId,
    messageId: options.deploymentId,
    title: options.title,
    type: 'standalone',
  });

  const deployArtifact = workbenchStore.artifacts.get()[options.deploymentId];
  deployArtifact.runner.handleDeployAction('building', 'running', { source: options.source });

  const pkgInfo = await readPackageJsonInfo(container);

  let hasRootIndexHtml = false;

  try {
    const entries = await container.fs.readdir('.');
    hasRootIndexHtml = entries.some((entry: unknown) => {
      if (typeof entry === 'string') {
        return entry === 'index.html';
      }

      return (entry as { name?: string })?.name === 'index.html';
    });
  } catch {
    hasRootIndexHtml = false;
  }

  // Plain static sites (no package.json, or package.json without scripts.build) skip `npm run build`
  const isExplicitStaticSite =
    (pkgInfo.parsed && !pkgInfo.hasBuildScript) || (!pkgInfo.parsed && hasRootIndexHtml && !artifact);

  if (isExplicitStaticSite) {
    deployArtifact.runner.handleDeployAction('deploying', 'running', { source: options.source });

    return {
      container,
      deployArtifact,
      buildDir: '.',
      projectTitle: artifact?.title,
    };
  }

  let rawBuildPath = '/dist';

  if (artifact?.runner) {
    const actionId = 'build-' + Date.now();

    const actionData: ActionCallbackData = {
      messageId: `${options.source} build`,
      artifactId: artifact.id,
      actionId,
      action: {
        type: 'build' as const,
        content: 'npm run build',
      },
    };

    artifact.runner.addAction(actionData);
    await artifact.runner.runAction(actionData);

    const buildOutput = artifact.runner.buildOutput;

    if (!buildOutput || buildOutput.exitCode !== 0) {
      deployArtifact.runner.handleDeployAction('building', 'failed', {
        error: formatBuildFailureOutput(buildOutput?.output),
        source: options.source,
      });
      throw new Error('Build failed');
    }

    rawBuildPath = buildOutput.path.replace('/home/project', '');
  } else {
    const buildProcess = await container.spawn('npm', ['run', 'build']);

    let output = '';

    const outputPromise = buildProcess.output.pipeTo(
      new WritableStream({
        write(data) {
          output += data;
        },
      }),
    );

    const exitCode = await buildProcess.exit;
    await outputPromise.catch(() => undefined);

    if (exitCode !== 0) {
      deployArtifact.runner.handleDeployAction('building', 'failed', {
        error: formatBuildFailureOutput(output),
        source: options.source,
      });
      throw new Error('Build failed');
    }
  }

  deployArtifact.runner.handleDeployAction('deploying', 'running', { source: options.source });

  const resolvedBuildDir = await resolveFirstExistingDir(container, [rawBuildPath, ...COMMON_OUTPUT_DIRS]);

  if (!resolvedBuildDir) {
    throw new Error('Could not find build output directory. Please check your build configuration.');
  }

  return {
    container,
    deployArtifact,
    buildDir: resolvedBuildDir,
    projectTitle: artifact?.title,
  };
}

export interface CollectedDeployFiles {
  files: Record<string, string>;
  binaryFiles: Record<string, string>;
}

async function readEntryContent(
  container: Awaited<typeof webcontainer>,
  fullPath: string,
  relativePath: string,
  out: CollectedDeployFiles,
) {
  if (isBinaryAssetPath(relativePath)) {
    const raw = (await container.fs.readFile(fullPath)) as unknown;

    if (raw instanceof Uint8Array) {
      if (raw.byteLength <= MAX_DEPLOY_BINARY_BYTES) {
        out.binaryFiles[relativePath] = bytesToBase64(raw);
      }

      return;
    }

    if (typeof raw === 'string') {
      out.files[relativePath] = raw;
    }

    return;
  }

  const content = await container.fs.readFile(fullPath, 'utf-8');
  out.files[relativePath] = content;
}

export async function collectDeployBuildFiles(
  container: Awaited<typeof webcontainer>,
  buildDir: string,
): Promise<CollectedDeployFiles> {
  const out: CollectedDeployFiles = { files: {}, binaryFiles: {} };

  async function walk(dirPath: string, baseRelative = ''): Promise<void> {
    const entries = await container.fs.readdir(dirPath, { withFileTypes: true });

    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name.startsWith('.env')) {
        continue;
      }

      const fullPath = dirPath === '.' ? entry.name : path.join(dirPath, entry.name);
      const relativePath = baseRelative ? `${baseRelative}/${entry.name}` : entry.name;

      if (entry.isFile()) {
        try {
          await readEntryContent(container, fullPath, relativePath, out);
        } catch (error) {
          console.warn(`Skipping build file ${fullPath}:`, error);
        }
      } else if (entry.isDirectory()) {
        await walk(fullPath, relativePath);
      }
    }
  }

  await walk(buildDir);

  return out;
}

export async function collectDeploySourceFiles(container: Awaited<typeof webcontainer>): Promise<CollectedDeployFiles> {
  const out: CollectedDeployFiles = { files: {}, binaryFiles: {} };

  async function walk(dirPath: string, baseRelative = ''): Promise<void> {
    const entries = await container.fs.readdir(dirPath, { withFileTypes: true });

    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SOURCE_EXCLUDED_DIRS.has(entry.name) || entry.name.startsWith('.')) {
          continue;
        }

        const fullDir = dirPath === '.' ? entry.name : path.join(dirPath, entry.name);
        const relDir = baseRelative ? `${baseRelative}/${entry.name}` : entry.name;
        await walk(fullDir, relDir);
        continue;
      }

      if (entry.isFile()) {
        if (entry.name.endsWith('.DS_Store') || entry.name.endsWith('.log') || entry.name.startsWith('.env')) {
          continue;
        }

        const fullPath = dirPath === '.' ? entry.name : path.join(dirPath, entry.name);
        const relativePath = baseRelative ? `${baseRelative}/${entry.name}` : entry.name;

        try {
          await readEntryContent(container, fullPath, relativePath, out);
        } catch (error) {
          console.warn(`Skipping source file ${fullPath}:`, error);
        }
      }
    }
  }

  try {
    await walk('.');
  } catch {
    await walk('/home/project');
  }

  return out;
}

export function resolveActiveProjectChatId(currentChatId: string | undefined): string {
  return currentChatId || workbenchStore.firstArtifact?.id || 'local-project';
}

export function hasDeployableProjectFiles(): boolean {
  try {
    const files = workbenchStore.files?.get?.();
    return Boolean(files && Object.keys(files).length > 0);
  } catch {
    return false;
  }
}
