import { z } from 'zod';
import { ApiError } from '~/lib/.server/api/errors';
import { createServiceRoleSupabaseClient } from '~/lib/.server/supabase/admin';
import { isSupabaseServiceRoleConfigured } from '~/lib/.server/supabase/env';
import { base64ToUint8Array, uint8ArrayToBase64 } from '~/lib/persistence/snapshotZip';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('server.persistence.projects');

const STORAGE_BUCKET = 'user-projects';
const MAX_SNAPSHOT_ZIP_BYTES = 50 * 1024 * 1024;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAFE_CLIENT_ID_REGEX = /^[a-zA-Z0-9._-]{1,128}$/;

export const cloudMessageSchema = z.object({
  id: z.string().min(1).max(128).optional(),
  role: z.enum(['user', 'assistant', 'system']),
  parts: z.array(z.unknown()).default([]),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const syncProjectRequestSchema = z.object({
  projectId: z.string().min(1).max(128).optional(),
  localId: z.string().min(1).max(128),
  urlId: z.string().min(1).max(128).optional(),
  title: z.string().max(255).default('Untitled Project'),
  description: z.string().max(1000).optional(),
  framework: z.string().max(64).default('vite'),
  chatMode: z.enum(['discuss', 'build']).default('build'),
  agentMode: z.boolean().default(true),
  promptId: z.string().max(128).default('default'),
  expectedVersion: z.number().int().positive().optional(),
  forceOverwrite: z.boolean().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  messages: z.array(cloudMessageSchema).max(500).default([]),
  snapshotZipBase64: z.string().optional(),
});

export type SyncProjectRequestInput = z.infer<typeof syncProjectRequestSchema>;

export interface CloudProjectRecord {
  id: string;
  userId: string;
  localId: string | null;
  urlId: string | null;
  title: string;
  description: string | null;
  framework: string | null;
  storagePath: string | null;
  version: number;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  conversationId?: string;
  chatMode?: 'discuss' | 'build';
  agentMode?: boolean;
}

export interface CloudProjectsListResult {
  configured: boolean;
  projects: CloudProjectRecord[];
}

export interface CloudProjectLoadResult {
  configured: boolean;
  project: CloudProjectRecord;
  messages: Array<{
    id: string;
    role: 'user' | 'assistant' | 'system';
    parts: unknown[];
    metadata?: Record<string, unknown>;
  }>;
  snapshotZipBase64: string | null;
}

function getAdminClientOrNull(context?: unknown) {
  if (!isSupabaseServiceRoleConfigured(context)) {
    return null;
  }
  return createServiceRoleSupabaseClient(context);
}

function normalizeProjectRow(row: Record<string, unknown>, conv?: Record<string, unknown>): CloudProjectRecord {
  const metadata =
    row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
      ? (row.metadata as Record<string, unknown>)
      : {};

  return {
    id: String(row.id),
    userId: String(row.user_id),
    localId: typeof metadata.localId === 'string' ? metadata.localId : null,
    urlId: typeof metadata.urlId === 'string' ? metadata.urlId : null,
    title: String(row.title ?? 'Untitled Project'),
    description: row.description ? String(row.description) : null,
    framework: row.framework ? String(row.framework) : null,
    storagePath: row.storage_path ? String(row.storage_path) : null,
    version: Number(row.version ?? 1),
    metadata,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    ...(conv
      ? {
          conversationId: String(conv.id),
          chatMode: conv.chat_mode === 'discuss' ? 'discuss' : 'build',
          agentMode: Boolean(conv.agent_mode ?? true),
        }
      : {}),
  };
}

async function findOwnedProjectRow(
  supabase: ReturnType<typeof createServiceRoleSupabaseClient>,
  userId: string,
  identifier: string,
): Promise<Record<string, unknown> | null> {
  const cleanId = identifier.trim();

  if (UUID_REGEX.test(cleanId)) {
    const { data, error } = await supabase
      .from('projects')
      .select('*')
      .eq('id', cleanId)
      .eq('user_id', userId)
      .maybeSingle();

    if (error) {
      throw new ApiError(`Failed to inspect project: ${error.message}`, { status: 500, code: 'db_error' });
    }
    if (data) {
      return data as Record<string, unknown>;
    }
  }

  if (!SAFE_CLIENT_ID_REGEX.test(cleanId)) {
    return null;
  }

  const byUrl = await supabase
    .from('projects')
    .select('*')
    .eq('user_id', userId)
    .eq('metadata->>urlId', cleanId)
    .maybeSingle();

  if (byUrl.data) {
    return byUrl.data as Record<string, unknown>;
  }

  const byLocal = await supabase
    .from('projects')
    .select('*')
    .eq('user_id', userId)
    .eq('metadata->>localId', cleanId)
    .maybeSingle();

  return (byLocal.data as Record<string, unknown> | null) ?? null;
}

export async function listUserProjects(userId: string, context?: unknown): Promise<CloudProjectsListResult> {
  const supabase = getAdminClientOrNull(context);
  if (!supabase) {
    return { configured: false, projects: [] };
  }

  const { data: projectRows, error } = await supabase
    .from('projects')
    .select('*')
    .eq('user_id', userId)
    .order('updated_at', { ascending: false })
    .limit(100);

  if (error) {
    throw new ApiError(`Failed to list projects: ${error.message}`, { status: 500, code: 'db_error' });
  }

  return {
    configured: true,
    projects: (projectRows ?? []).map((row) => normalizeProjectRow(row as Record<string, unknown>)),
  };
}

export async function loadUserProject(
  userId: string,
  projectOrLocalId: string,
  context?: unknown,
): Promise<CloudProjectLoadResult | null> {
  const supabase = getAdminClientOrNull(context);
  if (!supabase) {
    return null;
  }

  const projectRow = await findOwnedProjectRow(supabase, userId, projectOrLocalId);
  if (!projectRow) {
    return null;
  }

  const projectId = String(projectRow.id);

  const { data: convRow } = await supabase
    .from('conversations')
    .select('*')
    .eq('project_id', projectId)
    .eq('user_id', userId)
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  let messages: CloudProjectLoadResult['messages'] = [];
  if (convRow?.id) {
    const { data: msgRows, error: msgError } = await supabase
      .from('messages')
      .select('id, role, parts, created_at')
      .eq('conversation_id', convRow.id)
      .order('created_at', { ascending: true });

    if (msgError) {
      throw new ApiError(`Failed to load conversation messages: ${msgError.message}`, {
        status: 500,
        code: 'db_error',
      });
    }

    messages = (msgRows ?? []).map((row: Record<string, unknown>) => {
      const storedParts = Array.isArray(row.parts) ? row.parts : [];
      const metaEnvelope = storedParts.find(
        (p) => p && typeof p === 'object' && (p as { type?: string }).type === 'data-orix-meta',
      ) as { data?: { clientId?: string; metadata?: Record<string, unknown> } } | undefined;

      return {
        id: metaEnvelope?.data?.clientId || String(row.id),
        role: row.role as 'user' | 'assistant' | 'system',
        parts: storedParts.filter(
          (p) => !(p && typeof p === 'object' && (p as { type?: string }).type === 'data-orix-meta'),
        ),
        ...(metaEnvelope?.data?.metadata ? { metadata: metaEnvelope.data.metadata } : {}),
      };
    });
  }

  let snapshotZipBase64: string | null = null;
  const storagePath = projectRow.storage_path ? String(projectRow.storage_path) : null;

  if (storagePath) {
    // Defense-in-depth: never download objects outside this user's own folder prefix
    const expectedPrefix = `${userId}/`;
    if (!storagePath.startsWith(expectedPrefix)) {
      throw new ApiError('Invalid project storage path ownership.', { status: 403, code: 'forbidden' });
    }

    const { data: downloaded, error: dlError } = await supabase.storage.from(STORAGE_BUCKET).download(storagePath);
    if (!dlError && downloaded) {
      const arrayBuf = await downloaded.arrayBuffer();
      snapshotZipBase64 = uint8ArrayToBase64(new Uint8Array(arrayBuf));
    } else if (dlError) {
      logger.warn(`Failed to download project snapshot ${storagePath}`, dlError.message);
    }
  }

  return {
    configured: true,
    project: normalizeProjectRow(projectRow, convRow as Record<string, unknown> | undefined),
    messages,
    snapshotZipBase64,
  };
}

export async function syncUserProject(
  userId: string,
  input: SyncProjectRequestInput,
  context?: unknown,
): Promise<{ configured: boolean; project: CloudProjectRecord }> {
  const supabase = getAdminClientOrNull(context);
  if (!supabase) {
    throw new ApiError('Cloud persistence database is not configured.', {
      status: 503,
      code: 'persistence_unconfigured',
      isRetryable: true,
    });
  }

  let existing: Record<string, unknown> | null = null;
  if (input.projectId) {
    existing = await findOwnedProjectRow(supabase, userId, input.projectId);
  }
  if (!existing && input.urlId) {
    existing = await findOwnedProjectRow(supabase, userId, input.urlId);
  }
  if (!existing && input.localId) {
    existing = await findOwnedProjectRow(supabase, userId, input.localId);
  }

  if (existing && String(existing.user_id) !== userId) {
    throw new ApiError('Forbidden: project belongs to another user.', { status: 403, code: 'forbidden' });
  }

  if (
    existing &&
    input.expectedVersion !== undefined &&
    !input.forceOverwrite &&
    Number(existing.version) !== input.expectedVersion
  ) {
    throw new ApiError(
      `Project version conflict: cloud is at v${existing.version}, client sent expected v${input.expectedVersion}.`,
      { status: 409, code: 'version_conflict', isRetryable: false },
    );
  }

  let zipBytes: Uint8Array | null = null;
  if (input.snapshotZipBase64) {
    zipBytes = base64ToUint8Array(input.snapshotZipBase64);
    if (zipBytes.byteLength > MAX_SNAPSHOT_ZIP_BYTES) {
      throw new ApiError('Project archive exceeds the 50 MB cloud storage limit.', {
        status: 413,
        code: 'payload_too_large',
        isRetryable: false,
      });
    }
  }

  const projectId = existing ? String(existing.id) : crypto.randomUUID();
  const nextVersion = existing ? Number(existing.version ?? 1) + 1 : 1;
  const storagePath = zipBytes ? `${userId}/${projectId}/latest.zip` : (existing?.storage_path ? String(existing.storage_path) : null);
  const mergedMetadata = {
    ...(existing?.metadata && typeof existing.metadata === 'object' ? (existing.metadata as Record<string, unknown>) : {}),
    ...(input.metadata ?? {}),
    localId: input.localId,
    ...(input.urlId ? { urlId: input.urlId } : {}),
  };

  if (zipBytes && storagePath) {
    const { error: uploadError } = await supabase.storage.from(STORAGE_BUCKET).upload(storagePath, zipBytes, {
      contentType: 'application/zip',
      upsert: true,
    });

    if (uploadError) {
      throw new ApiError(`Failed to upload snapshot archive: ${uploadError.message}`, {
        status: 500,
        code: 'storage_upload_failed',
        isRetryable: true,
      });
    }
  }

  let savedProjectRow: Record<string, unknown>;
  if (existing) {
    const updateQuery = supabase
      .from('projects')
      .update({
        title: input.title || String(existing.title),
        description: input.description ?? existing.description,
        framework: input.framework || String(existing.framework ?? 'vite'),
        storage_path: storagePath,
        version: nextVersion,
        metadata: mergedMetadata,
      })
      .eq('id', projectId)
      .eq('user_id', userId);

    const { data, error } = await (
      input.expectedVersion !== undefined && !input.forceOverwrite
        ? updateQuery.eq('version', input.expectedVersion)
        : updateQuery
    )
      .select('*')
      .maybeSingle();

    if (error) {
      throw new ApiError(`Failed to update cloud project: ${error.message}`, { status: 500, code: 'db_error' });
    }
    if (!data) {
      throw new ApiError('Project was modified concurrently by another session.', {
        status: 409,
        code: 'version_conflict',
      });
    }
    savedProjectRow = data as Record<string, unknown>;
  } else {
    const { data, error } = await supabase
      .from('projects')
      .insert({
        id: projectId,
        user_id: userId,
        title: input.title || 'Untitled Project',
        description: input.description ?? null,
        framework: input.framework || 'vite',
        storage_path: storagePath,
        version: 1,
        metadata: mergedMetadata,
      })
      .select('*')
      .single();

    if (error || !data) {
      throw new ApiError(`Failed to create cloud project: ${error?.message ?? 'unknown error'}`, {
        status: 500,
        code: 'db_error',
      });
    }
    savedProjectRow = data as Record<string, unknown>;
  }

  // Upsert primary conversation for this project
  const { data: existingConv } = await supabase
    .from('conversations')
    .select('*')
    .eq('project_id', projectId)
    .eq('user_id', userId)
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  let conversationRow: Record<string, unknown>;
  if (existingConv) {
    const { data, error } = await supabase
      .from('conversations')
      .update({
        title: input.title || String(existingConv.title),
        prompt_id: input.promptId,
        chat_mode: input.chatMode,
        agent_mode: input.agentMode,
      })
      .eq('id', existingConv.id)
      .eq('user_id', userId)
      .select('*')
      .single();

    if (error || !data) {
      throw new ApiError(`Failed to update conversation: ${error?.message ?? 'unknown error'}`, {
        status: 500,
        code: 'db_error',
      });
    }
    conversationRow = data as Record<string, unknown>;
  } else {
    const { data, error } = await supabase
      .from('conversations')
      .insert({
        project_id: projectId,
        user_id: userId,
        title: input.title || 'New Conversation',
        prompt_id: input.promptId,
        chat_mode: input.chatMode,
        agent_mode: input.agentMode,
      })
      .select('*')
      .single();

    if (error || !data) {
      throw new ApiError(`Failed to create conversation: ${error?.message ?? 'unknown error'}`, {
        status: 500,
        code: 'db_error',
      });
    }
    conversationRow = data as Record<string, unknown>;
  }

  // Replace message log in chronological order when messages are provided
  if (input.messages.length > 0) {
    const conversationId = String(conversationRow.id);
    const { error: delError } = await supabase.from('messages').delete().eq('conversation_id', conversationId);

    if (delError) {
      throw new ApiError(`Failed to sync messages: ${delError.message}`, { status: 500, code: 'db_error' });
    }

    const baseTime = Date.now();
    const rowsToInsert = input.messages.map((msg, index) => {
      const partsWithMeta = [
        ...msg.parts,
        ...(msg.id || msg.metadata
          ? [{ type: 'data-orix-meta', data: { clientId: msg.id, metadata: msg.metadata } }]
          : []),
      ];

      return {
        conversation_id: conversationId,
        role: msg.role,
        parts: partsWithMeta,
        created_at: new Date(baseTime + index).toISOString(),
      };
    });

    const { error: insError } = await supabase.from('messages').insert(rowsToInsert);
    if (insError) {
      throw new ApiError(`Failed to insert synced messages: ${insError.message}`, {
        status: 500,
        code: 'db_error',
      });
    }
  }

  return {
    configured: true,
    project: normalizeProjectRow(savedProjectRow, conversationRow),
  };
}

export async function deleteUserProject(
  userId: string,
  projectOrLocalId: string,
  context?: unknown,
): Promise<{ deleted: boolean }> {
  const supabase = getAdminClientOrNull(context);
  if (!supabase) {
    throw new ApiError('Cloud persistence database is not configured.', {
      status: 503,
      code: 'persistence_unconfigured',
    });
  }

  const existing = await findOwnedProjectRow(supabase, userId, projectOrLocalId);
  if (!existing) {
    return { deleted: false };
  }

  const projectId = String(existing.id);
  const storagePath = existing.storage_path ? String(existing.storage_path) : null;

  if (storagePath && storagePath.startsWith(`${userId}/`)) {
    await supabase.storage.from(STORAGE_BUCKET).remove([storagePath]);
  }

  const { error } = await supabase.from('projects').delete().eq('id', projectId).eq('user_id', userId);
  if (error) {
    throw new ApiError(`Failed to delete cloud project: ${error.message}`, { status: 500, code: 'db_error' });
  }

  return { deleted: true };
}
