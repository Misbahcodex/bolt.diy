import JSZip from 'jszip';
import type { FileMap } from '~/lib/stores/files';
import type { Snapshot } from './types';
import { WORK_DIR } from '~/utils/constants';

const SNAPSHOT_META_PATH = '.orix/snapshot-meta.json';
const IGNORED_PATH_PREFIXES = ['node_modules/', '.git/', '.vite/', 'dist/', '.react-router/', '.next/'];

export interface SnapshotArchiveMeta {
  chatIndex: string;
  summary?: string;
  preserveMessagesOnRestore?: boolean;
}

function isSafeArchiveRelativePath(relPath: string): boolean {
  if (!relPath || relPath.startsWith('/') || relPath.startsWith('\\') || relPath.includes('\0')) {
    return false;
  }

  if (/^[a-zA-Z]:/.test(relPath)) {
    return false;
  }

  const normalized = relPath.replace(/\\/g, '/');
  return !normalized.split('/').some((segment) => segment === '..' || segment === '.');
}

function stripWorkDirPrefix(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const workDirPrefix = `${WORK_DIR}/`;

  if (normalized.startsWith(workDirPrefix)) {
    return normalized.slice(workDirPrefix.length);
  }

  return normalized.replace(/^\/+/, '');
}

function shouldExcludeRelativePath(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/');
  return (
    normalized === SNAPSHOT_META_PATH ||
    IGNORED_PATH_PREFIXES.some((prefix) => normalized === prefix.slice(0, -1) || normalized.startsWith(prefix))
  );
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }

  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function base64ToUint8Array(base64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(base64, 'base64'));
  }

  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function looksBinaryBytes(bytes: Uint8Array): boolean {
  // Check for NUL bytes or invalid UTF-8 sequences
  for (let i = 0; i < Math.min(bytes.length, 4096); i++) {
    if (bytes[i] === 0) {
      return true;
    }
  }

  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return false;
  } catch {
    return true;
  }
}

export async function exportSnapshotToZip(
  files: FileMap,
  meta?: Partial<SnapshotArchiveMeta>,
): Promise<Uint8Array> {
  const zip = new JSZip();
  const binaryManifest: Record<string, boolean> = {};

  for (const [fullPath, entry] of Object.entries(files)) {
    if (!entry) {
      continue;
    }

    const relPath = stripWorkDirPrefix(fullPath);
    if (!isSafeArchiveRelativePath(relPath) || shouldExcludeRelativePath(relPath)) {
      continue;
    }

    if (entry.type === 'folder') {
      zip.folder(relPath);
      continue;
    }

    if (entry.type === 'file') {
      if (entry.isBinary) {
        binaryManifest[relPath] = true;
        zip.file(relPath, base64ToUint8Array(entry.content), { binary: true });
      } else {
        zip.file(relPath, entry.content ?? '');
      }
    }
  }

  const metadataPayload = {
    chatIndex: meta?.chatIndex ?? '',
    summary: meta?.summary,
    preserveMessagesOnRestore: meta?.preserveMessagesOnRestore ?? true,
    binaryFiles: Object.keys(binaryManifest),
  };

  zip.file(SNAPSHOT_META_PATH, JSON.stringify(metadataPayload));

  return zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}

export async function importSnapshotFromZip(zipBytes: Uint8Array): Promise<Snapshot> {
  const zip = await JSZip.loadAsync(zipBytes);
  let chatIndex = '';
  let summary: string | undefined;
  let preserveMessagesOnRestore = true;
  let declaredBinarySet = new Set<string>();

  const metaEntry = zip.file(SNAPSHOT_META_PATH);
  if (metaEntry) {
    try {
      const parsed = JSON.parse(await metaEntry.async('string')) as {
        chatIndex?: string;
        summary?: string;
        preserveMessagesOnRestore?: boolean;
        binaryFiles?: string[];
      };
      chatIndex = typeof parsed.chatIndex === 'string' ? parsed.chatIndex : '';
      summary = typeof parsed.summary === 'string' ? parsed.summary : undefined;
      preserveMessagesOnRestore = parsed.preserveMessagesOnRestore ?? true;
      if (Array.isArray(parsed.binaryFiles)) {
        declaredBinarySet = new Set(parsed.binaryFiles);
      }
    } catch {
      // Ignore malformed metadata and proceed restoring workspace files safely
    }
  }

  const files: FileMap = {};

  for (const [entryPath, zipObj] of Object.entries(zip.files)) {
    const cleanRel = entryPath.replace(/\/+$/, '');
    if (!cleanRel || cleanRel === SNAPSHOT_META_PATH || !isSafeArchiveRelativePath(cleanRel)) {
      continue;
    }

    if (shouldExcludeRelativePath(cleanRel)) {
      continue;
    }

    const fullPath = `${WORK_DIR}/${cleanRel}`;
    if (zipObj.dir) {
      files[fullPath] = { type: 'folder' };
      continue;
    }

    const rawBytes = await zipObj.async('uint8array');
    const isBinary = declaredBinarySet.has(cleanRel) || looksBinaryBytes(rawBytes);

    files[fullPath] = {
      type: 'file',
      isBinary,
      content: isBinary ? uint8ArrayToBase64(rawBytes) : new TextDecoder('utf-8').decode(rawBytes),
    };
  }

  return {
    chatIndex,
    files,
    summary,
    preserveMessagesOnRestore,
  };
}
