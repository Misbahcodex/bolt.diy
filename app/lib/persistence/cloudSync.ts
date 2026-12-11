import type { UIMessage } from 'ai';
import type { IChatMetadata } from './db';
import { base64ToUint8Array, exportSnapshotToZip, importSnapshotFromZip, uint8ArrayToBase64 } from './snapshotZip';
import type { Snapshot } from './types';
import type { FileMap } from '~/lib/stores/files';

export interface CloudProjectSummary {
  id: string;
  localId: string | null;
  urlId: string | null;
  title: string;
  description: string | null;
  version: number;
  updatedAt: string;
  metadata?: IChatMetadata;
}

export interface LoadedCloudProject {
  configured: boolean;
  project: CloudProjectSummary & {
    chatMode?: 'discuss' | 'build';
    agentMode?: boolean;
  };
  messages: UIMessage[];
  snapshot?: Snapshot;
}

const projectVersionCache = new Map<string, number>();
const syncQueuesByProject = new Map<string, Promise<unknown>>();

export function getKnownCloudVersion(localOrCloudId: string): number | undefined {
  return projectVersionCache.get(localOrCloudId);
}

export async function fetchCloudProjects(): Promise<{ configured: boolean; projects: CloudProjectSummary[] }> {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') {
    return { configured: false, projects: [] };
  }

  try {
    const response = await fetch('/api/projects', {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });

    if (!response.ok) {
      return { configured: false, projects: [] };
    }

    const data = (await response.json()) as {
      configured?: boolean;
      projects?: CloudProjectSummary[];
    };

    for (const p of data.projects ?? []) {
      projectVersionCache.set(p.id, p.version);

      if (p.localId) {
        projectVersionCache.set(p.localId, p.version);
      }

      if (p.urlId) {
        projectVersionCache.set(p.urlId, p.version);
      }
    }

    return {
      configured: Boolean(data.configured),
      projects: Array.isArray(data.projects) ? data.projects : [],
    };
  } catch {
    return { configured: false, projects: [] };
  }
}

export async function fetchCloudProject(projectOrUrlId: string): Promise<LoadedCloudProject | null> {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') {
    return null;
  }

  try {
    const response = await fetch(`/api/projects/${encodeURIComponent(projectOrUrlId)}`, {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });

    if (!response.ok) {
      return null;
    }

    const data = (await response.json()) as {
      configured: boolean;
      project: LoadedCloudProject['project'];
      messages: UIMessage[];
      snapshotZipBase64: string | null;
    };

    if (!data?.project) {
      return null;
    }

    projectVersionCache.set(data.project.id, data.project.version);

    if (data.project.localId) {
      projectVersionCache.set(data.project.localId, data.project.version);
    }

    if (data.project.urlId) {
      projectVersionCache.set(data.project.urlId, data.project.version);
    }

    let snapshot: Snapshot | undefined;

    if (data.snapshotZipBase64) {
      snapshot = await importSnapshotFromZip(base64ToUint8Array(data.snapshotZipBase64));
    }

    return {
      configured: Boolean(data.configured),
      project: data.project,
      messages: Array.isArray(data.messages) ? data.messages : [],
      snapshot,
    };
  } catch {
    return null;
  }
}

async function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function executeSyncProjectToCloud(params: {
  localId: string;
  urlId?: string;
  title: string;
  description?: string;
  messages: UIMessage[];
  files?: FileMap;
  summary?: string;
  chatIndex?: string;
  metadata?: IChatMetadata;
  forceOverwrite?: boolean;
}): Promise<{ status: 'synced' | 'unconfigured' | 'conflict' | 'error'; version?: number }> {
  let snapshotZipBase64: string | undefined;

  if (params.files && Object.keys(params.files).length > 0) {
    const zipBytes = await exportSnapshotToZip(params.files, {
      chatIndex: params.chatIndex ?? '',
      summary: params.summary,
      preserveMessagesOnRestore: true,
    });
    snapshotZipBase64 = uint8ArrayToBase64(zipBytes);
  }

  const expectedVersion = params.forceOverwrite
    ? undefined
    : (getKnownCloudVersion(params.localId) ?? (params.urlId ? getKnownCloudVersion(params.urlId) : undefined));

  const payload = {
    localId: params.localId,
    ...(params.urlId ? { urlId: params.urlId } : {}),
    title: params.title || 'Untitled Project',
    ...(params.description ? { description: params.description } : {}),
    ...(expectedVersion ? { expectedVersion } : {}),
    ...(params.forceOverwrite ? { forceOverwrite: true } : {}),
    ...(params.metadata ? { metadata: params.metadata as unknown as Record<string, unknown> } : {}),
    messages: params.messages.map((m) => ({
      id: m.id,
      role: m.role,
      parts: Array.isArray((m as { parts?: unknown[] }).parts) ? (m as { parts: unknown[] }).parts : [],
      ...(m.metadata ? { metadata: m.metadata as Record<string, unknown> } : {}),
    })),
    ...(snapshotZipBase64 ? { snapshotZipBase64 } : {}),
  };

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch('/api/projects/sync', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (response.status === 503) {
        return { status: 'unconfigured' };
      }

      if (response.status === 409) {
        return { status: 'conflict' };
      }

      if (response.ok) {
        const result = (await response.json()) as { project?: { id: string; version: number } };

        if (result.project) {
          projectVersionCache.set(result.project.id, result.project.version);
          projectVersionCache.set(params.localId, result.project.version);

          if (params.urlId) {
            projectVersionCache.set(params.urlId, result.project.version);
          }
        }

        return { status: 'synced', version: result.project?.version };
      }

      if (response.status >= 500 && attempt === 0) {
        await sleep(500);
        continue;
      }

      return { status: 'error' };
    } catch {
      if (attempt === 0) {
        await sleep(500);
        continue;
      }

      return { status: 'error' };
    }
  }

  return { status: 'error' };
}

export async function syncProjectToCloud(
  params: Parameters<typeof executeSyncProjectToCloud>[0],
): Promise<{ status: 'synced' | 'unconfigured' | 'conflict' | 'error'; version?: number }> {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') {
    return { status: 'unconfigured' };
  }

  const queueKey = params.localId || params.urlId || '';
  const previous = queueKey ? (syncQueuesByProject.get(queueKey) ?? Promise.resolve()) : Promise.resolve();
  const current = previous.catch(() => undefined).then(() => executeSyncProjectToCloud(params));

  if (!queueKey) {
    return current;
  }

  const tracked = current.finally(() => {
    if (syncQueuesByProject.get(queueKey) === tracked) {
      syncQueuesByProject.delete(queueKey);
    }
  });

  syncQueuesByProject.set(queueKey, tracked);

  return tracked;
}

export async function deleteCloudProject(projectOrUrlId: string): Promise<boolean> {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') {
    return false;
  }

  try {
    const response = await fetch(`/api/projects/${encodeURIComponent(projectOrUrlId)}`, {
      method: 'DELETE',
      credentials: 'same-origin',
    });
    return response.ok;
  } catch {
    return false;
  }
}
