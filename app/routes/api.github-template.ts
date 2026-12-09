import { unzipSync } from 'fflate';
import { withAuthenticatedApi } from '~/lib/.server/auth/guard';

export const MAX_ARCHIVE_BYTES = 15 * 1024 * 1024;
export const MAX_UNCOMPRESSED_BYTES = 40 * 1024 * 1024;
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_FILE_COUNT = 3000;
export const TEMPLATE_CACHE_TTL_SECONDS = 3600;

const MAX_REDIRECTS = 5;
const ALLOWED_AUTH_HOSTS = new Set(['codeload.github.com', 'github.com']);
const OWNER_REPO_REGEX = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const KNOWN_BINARY_EXTENSIONS = new Set([
  '.avif',
  '.bin',
  '.bmp',
  '.dll',
  '.dylib',
  '.eot',
  '.exe',
  '.fig',
  '.gif',
  '.gz',
  '.icns',
  '.ico',
  '.jpeg',
  '.jpg',
  '.mp3',
  '.mp4',
  '.ogg',
  '.otf',
  '.pdf',
  '.png',
  '.psd',
  '.sketch',
  '.so',
  '.tar',
  '.ttf',
  '.wasm',
  '.wav',
  '.webm',
  '.webp',
  '.woff',
  '.woff2',
  '.zip',
]);

export interface TemplateFile {
  name: string;
  path: string;
  content: string;
}

export interface SkippedTemplateFile {
  path: string;
  reason: 'binary' | 'oversized-binary';
  bytes?: number;
}

export interface TemplateArchiveLoadResult {
  httpStatus: number;
  files: TemplateFile[];
  skippedFiles: SkippedTemplateFile[];
  totalBytes: number;
}

export class TemplateDownloadError extends Error {
  httpStatus?: number;

  constructor(message: string, httpStatus?: number) {
    super(message);
    this.name = 'TemplateDownloadError';
    this.httpStatus = httpStatus;
  }
}

function decodeTextFile(bytes: Uint8Array): string | null {
  /*
   * Starter templates are injected through text-based boltAction tags, so binary
   * assets cannot be represented safely in this response format.
   */
  if (bytes.includes(0)) {
    return null;
  }

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function isLikelyBinaryPath(filePath: string): boolean {
  const baseName = filePath.split('/').pop() || '';
  const dotIndex = baseName.lastIndexOf('.');

  if (dotIndex < 0) {
    return false;
  }

  return KNOWN_BINARY_EXTENSIONS.has(baseName.slice(dotIndex).toLowerCase());
}

function isValidRepoSlug(repo: string): boolean {
  if (!OWNER_REPO_REGEX.test(repo)) {
    return false;
  }

  const [owner, name] = repo.split('/');

  return owner !== '.' && owner !== '..' && name !== '.' && name !== '..';
}

async function fetchArchiveWithScopedAuth(initialUrl: string, githubToken?: string): Promise<Response> {
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const parsed = new URL(currentUrl);
    const sendAuth = Boolean(githubToken) && ALLOWED_AUTH_HOSTS.has(parsed.hostname);

    const buildHeaders = (withAuth: boolean) => {
      const headers = new Headers();
      headers.set('User-Agent', 'orix-studio');

      if (withAuth && githubToken) {
        headers.set('Authorization', `Bearer ${githubToken}`);
      }

      return headers;
    };

    let response = await fetch(currentUrl, { headers: buildHeaders(sendAuth), redirect: 'manual' });

    // A stale or invalid optional token should not block public template downloads.
    if (response.status === 401 && sendAuth) {
      response = await fetch(currentUrl, { headers: buildHeaders(false), redirect: 'manual' });
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');

      if (!location) {
        throw new TemplateDownloadError(`GitHub archive redirect (${response.status}) had no Location header.`);
      }

      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }

    return response;
  }

  throw new TemplateDownloadError(`Exceeded maximum redirects (${MAX_REDIRECTS}) downloading template archive.`);
}

async function readBoundedResponseBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  const rawLength = response.headers.get('content-length');

  if (rawLength !== null) {
    const declaredLength = Number(rawLength);

    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      await response.body?.cancel?.().catch(() => undefined);
      throw new TemplateDownloadError(
        `Template archive exceeds maximum compressed size limit (${maxBytes / (1024 * 1024)} MB).`,
      );
    }
  }

  if (!response.body) {
    const buffer = new Uint8Array(await response.arrayBuffer());

    if (buffer.byteLength > maxBytes) {
      throw new TemplateDownloadError(
        `Template archive exceeds maximum compressed size limit (${maxBytes / (1024 * 1024)} MB).`,
      );
    }

    return buffer;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];

  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();

    if (done) {
      break;
    }

    if (!value) {
      continue;
    }

    totalBytes += value.byteLength;

    if (totalBytes > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new TemplateDownloadError(
        `Template archive exceeds maximum compressed size limit (${maxBytes / (1024 * 1024)} MB).`,
      );
    }

    chunks.push(value);
  }

  const combined = new Uint8Array(totalBytes);

  let offset = 0;

  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return combined;
}

function stripSharedTopLevelFolder(entries: Record<string, Uint8Array>): Array<[string, Uint8Array]> {
  const names = Object.keys(entries);

  if (names.length === 0) {
    return [];
  }

  const firstSlash = names[0].indexOf('/');
  const sharedPrefix = firstSlash > 0 ? names[0].slice(0, firstSlash + 1) : '';
  const allSharePrefix = Boolean(sharedPrefix) && names.every((name) => name.startsWith(sharedPrefix));

  return names.map((name) => [allSharePrefix ? name.slice(sharedPrefix.length) : name, entries[name]]);
}

function stripSharedTopLevelPrefix(path: string, sharedPrefix: string): string {
  return sharedPrefix && path.startsWith(sharedPrefix) ? path.slice(sharedPrefix.length) : path;
}

function extractArchiveFiles(zipBytes: Uint8Array): {
  files: TemplateFile[];
  skippedFiles: SkippedTemplateFile[];
  totalBytes: number;
} {
  let fileCount = 0;
  let declaredUncompressedBytes = 0;

  const skippedOversizedBinaryPaths: Array<{ name: string; bytes: number }> = [];

  let rawEntries: Record<string, Uint8Array>;

  try {
    rawEntries = unzipSync(zipBytes, {
      filter(file) {
        if (file.name.includes('\0') || file.name.includes('\\') || file.name.startsWith('/')) {
          throw new TemplateDownloadError(`Unsafe archive entry path rejected: ${file.name}`);
        }

        const segments = file.name.split('/').filter(Boolean);

        if (segments.includes('..')) {
          throw new TemplateDownloadError(`Unsafe archive entry path rejected: ${file.name}`);
        }

        if (file.name.endsWith('/')) {
          return false;
        }

        if (segments.includes('.git') || segments.includes('node_modules')) {
          return false;
        }

        if (file.originalSize > MAX_UNCOMPRESSED_BYTES) {
          throw new TemplateDownloadError(
            `Template archive entry "${file.name}" exceeds total uncompressed size limit (${MAX_UNCOMPRESSED_BYTES / (1024 * 1024)} MB).`,
          );
        }

        if (file.originalSize > MAX_FILE_BYTES) {
          if (isLikelyBinaryPath(file.name)) {
            console.warn(
              `[github-template] Skipping large binary file "${file.name}" (${file.originalSize} bytes exceeds ${MAX_FILE_BYTES / (1024 * 1024)} MB limit).`,
            );
            skippedOversizedBinaryPaths.push({ name: file.name, bytes: file.originalSize });

            return false;
          }

          throw new TemplateDownloadError(
            `Template file "${file.name}" exceeds single-file size limit (${MAX_FILE_BYTES / (1024 * 1024)} MB).`,
          );
        }

        fileCount += 1;

        if (fileCount > MAX_FILE_COUNT) {
          throw new TemplateDownloadError(`Template archive exceeds maximum file count limit (${MAX_FILE_COUNT}).`);
        }

        declaredUncompressedBytes += file.originalSize;

        if (declaredUncompressedBytes > MAX_UNCOMPRESSED_BYTES) {
          throw new TemplateDownloadError(
            `Template archive exceeds total uncompressed size limit (${MAX_UNCOMPRESSED_BYTES / (1024 * 1024)} MB).`,
          );
        }

        return true;
      },
    });
  } catch (error) {
    if (error instanceof TemplateDownloadError) {
      throw error;
    }

    throw new TemplateDownloadError(
      `Failed to extract starter template archive: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  let actualUncompressedBytes = 0;

  const entryNames = Object.keys(rawEntries);
  const firstSlash = entryNames[0]?.indexOf('/') ?? -1;

  const sharedPrefix =
    firstSlash > 0 && entryNames.every((name) => name.startsWith(entryNames[0].slice(0, firstSlash + 1)))
      ? entryNames[0].slice(0, firstSlash + 1)
      : '';

  const extractedFiles: TemplateFile[] = [];

  const skippedFiles: SkippedTemplateFile[] = skippedOversizedBinaryPaths.map((entry) => ({
    path: stripSharedTopLevelPrefix(entry.name, sharedPrefix),
    reason: 'oversized-binary' as const,
    bytes: entry.bytes,
  }));

  for (const [relativePath, bytes] of stripSharedTopLevelFolder(rawEntries)) {
    if (!relativePath) {
      continue;
    }

    const segments = relativePath.split('/').filter(Boolean);

    if (segments.includes('.git') || segments.includes('node_modules')) {
      continue;
    }

    actualUncompressedBytes += bytes.byteLength;

    if (actualUncompressedBytes > MAX_UNCOMPRESSED_BYTES) {
      throw new TemplateDownloadError(
        `Template archive exceeds total uncompressed size limit (${MAX_UNCOMPRESSED_BYTES / (1024 * 1024)} MB).`,
      );
    }

    const content = decodeTextFile(bytes);

    if (bytes.byteLength > MAX_FILE_BYTES) {
      if (content === null) {
        console.warn(
          `[github-template] Skipping large binary file "${relativePath}" (${bytes.byteLength} bytes exceeds ${MAX_FILE_BYTES / (1024 * 1024)} MB limit).`,
        );
        skippedFiles.push({ path: relativePath, reason: 'oversized-binary', bytes: bytes.byteLength });
        continue;
      }

      throw new TemplateDownloadError(
        `Template file "${relativePath}" exceeds single-file size limit (${MAX_FILE_BYTES / (1024 * 1024)} MB).`,
      );
    }

    if (content === null) {
      skippedFiles.push({ path: relativePath, reason: 'binary', bytes: bytes.byteLength });
      continue;
    }

    extractedFiles.push({
      name: relativePath.split('/').pop() || '',
      path: relativePath,
      content,
    });
  }

  if (extractedFiles.length === 0) {
    throw new TemplateDownloadError('Starter template archive did not contain any usable files.');
  }

  return { files: extractedFiles, skippedFiles, totalBytes: actualUncompressedBytes };
}

export async function loadGitHubTemplateArchive(
  repo: string,
  githubToken?: string,
): Promise<TemplateArchiveLoadResult> {
  if (!isValidRepoSlug(repo)) {
    throw new TemplateDownloadError('A valid repository name (owner/repo) is required.');
  }

  const archiveUrl = `https://codeload.github.com/${repo}/zip/HEAD`;
  const archiveResponse = await fetchArchiveWithScopedAuth(archiveUrl, githubToken);

  if (!archiveResponse.ok) {
    const statusDetail =
      archiveResponse.status === 403 || archiveResponse.status === 429
        ? `GitHub rate limit exceeded (HTTP ${archiveResponse.status}) while downloading ${repo}. Set GITHUB_TOKEN to raise the limit.`
        : `Failed to download starter template ${repo} (HTTP ${archiveResponse.status}).`;

    throw new TemplateDownloadError(statusDetail, archiveResponse.status);
  }

  const zipBytes = await readBoundedResponseBytes(archiveResponse, MAX_ARCHIVE_BYTES);
  const { files, skippedFiles, totalBytes } = extractArchiveFiles(zipBytes);

  return {
    httpStatus: archiveResponse.status,
    files,
    skippedFiles,
    totalBytes,
  };
}

function getTemplateEdgeCache(): Cache | undefined {
  if (typeof caches === 'undefined') {
    return undefined;
  }

  return (caches as CacheStorage & { default?: Cache }).default;
}

async function githubTemplateLoader({ request, context }: { request: Request; context: any }) {
  const url = new URL(request.url);
  const repo = url.searchParams.get('repo')?.trim();

  if (!repo || !isValidRepoSlug(repo)) {
    return Response.json({ error: 'A valid repository name (owner/repo) is required.' }, { status: 400 });
  }

  const edgeCache = getTemplateEdgeCache();
  const cacheKey = new Request(`https://github-template-cache.internal/v1?repo=${encodeURIComponent(repo)}&ref=HEAD`);

  if (edgeCache) {
    try {
      const cached = await edgeCache.match(cacheKey);

      if (cached && cached.ok) {
        return new Response(cached.body, {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': `public, max-age=${TEMPLATE_CACHE_TTL_SECONDS}`,
          },
        });
      }
    } catch (cacheReadError) {
      console.warn('[github-template] Cache lookup skipped:', cacheReadError);
    }
  }

  try {
    const githubToken =
      context?.cloudflare?.env?.GITHUB_TOKEN || process.env.GITHUB_TOKEN || process.env.VITE_GITHUB_ACCESS_TOKEN;

    const { files: extractedFiles } = await loadGitHubTemplateArchive(repo, githubToken);
    const serialized = JSON.stringify(extractedFiles);

    const responseHeaders = {
      'Content-Type': 'application/json',
      'Cache-Control': `public, max-age=${TEMPLATE_CACHE_TTL_SECONDS}`,
    };

    if (edgeCache) {
      try {
        await edgeCache.put(cacheKey, new Response(serialized, { status: 200, headers: responseHeaders }));
      } catch (cacheWriteError) {
        console.warn('[github-template] Cache write skipped:', cacheWriteError);
      }
    }

    return new Response(serialized, { status: 200, headers: responseHeaders });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('Error processing GitHub template:', { repo, message });

    return Response.json(
      {
        error: message || 'Failed to fetch starter template archive.',
        details: message,
      },
      { status: 502 },
    );
  }
}

export const loader = withAuthenticatedApi(githubTemplateLoader, {
  allowedMethods: ['GET'],
  rateLimit: false,
});
