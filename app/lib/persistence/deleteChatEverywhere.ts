export type CloudDeleteResult =
  { ok: true; status: 'deleted' | 'not_found' | 'skipped' } | { ok: false; message: string };

export interface DeleteChatEverywhereItem {
  id: string;
  urlId?: string;
}

export interface DeleteChatEverywhereOptions {
  item: DeleteChatEverywhereItem;
  db: IDBDatabase | undefined;
  currentChatId?: string;
  cloudEnabled: boolean;
  inFlightIds?: Set<string>;
  deleteCloudProjectFn?: (targetId: string) => Promise<CloudDeleteResult>;
  deleteLocalById: (database: IDBDatabase, id: string) => Promise<void>;
  refreshList: () => Promise<void> | void;
  navigateToStudio: () => void;
  onSuccess: (message: string) => void;
  onError: (message: string) => void;
}

export type DeleteChatEverywhereResult =
  { status: 'deleted' } | { status: 'already_in_progress' } | { status: 'cloud_error' };

export const CLOUD_DELETE_ERROR_MESSAGE =
  "Couldn't delete this chat from the cloud. Check your connection and try again.";

export async function defaultDeleteCloudProjectWithStatus(projectOrUrlId: string): Promise<CloudDeleteResult> {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') {
    return { ok: true, status: 'skipped' };
  }

  try {
    const response = await fetch(`/api/projects/${encodeURIComponent(projectOrUrlId)}`, {
      method: 'DELETE',
      credentials: 'same-origin',
    });

    if (response.ok) {
      return { ok: true, status: 'deleted' };
    }

    if (response.status === 404) {
      return { ok: true, status: 'not_found' };
    }

    return { ok: false, message: CLOUD_DELETE_ERROR_MESSAGE };
  } catch {
    return { ok: false, message: CLOUD_DELETE_ERROR_MESSAGE };
  }
}

export function clearLocalSnapshotKeys(id: string, urlId?: string): void {
  try {
    if (typeof localStorage === 'undefined') {
      return;
    }

    localStorage.removeItem(`snapshot:${id}`);

    if (urlId && urlId !== id) {
      localStorage.removeItem(`snapshot:${urlId}`);
    }
  } catch {
    // Ignore storage unavailability or security restrictions.
  }
}

/**
 * Deletes a chat across cloud persistence, IndexedDB, and legacy localStorage snapshots in strict order:
 * 1. If cloud is enabled/authenticated, await cloud delete first (404 treated as success; errors abort local delete).
 * 2. Delete IndexedDB record/snapshot if local db is available (cloud-only entries work when db is undefined).
 * 3. Clean up snapshot:<id> (and snapshot:<urlId> if distinct) from localStorage inside try/catch.
 * 4. Refresh the sidebar list and emit the success toast.
 * 5. Navigate to /studio only if the deleted chat is currently open.
 */
export async function deleteChatEverywhere(options: DeleteChatEverywhereOptions): Promise<DeleteChatEverywhereResult> {
  const {
    item,
    db,
    currentChatId,
    cloudEnabled,
    inFlightIds,
    deleteCloudProjectFn = defaultDeleteCloudProjectWithStatus,
    deleteLocalById,
    refreshList,
    navigateToStudio,
    onSuccess,
    onError,
  } = options;

  if (inFlightIds?.has(item.id)) {
    return { status: 'already_in_progress' };
  }

  inFlightIds?.add(item.id);

  try {
    if (cloudEnabled) {
      const targetCloudId = item.urlId || item.id;
      const cloudResult = await deleteCloudProjectFn(targetCloudId);

      if (!cloudResult.ok) {
        onError(cloudResult.message);

        return { status: 'cloud_error' };
      }
    }

    if (db) {
      await deleteLocalById(db, item.id);
    }

    clearLocalSnapshotKeys(item.id, item.urlId);

    await refreshList();
    onSuccess('Chat deleted');

    const isOpenChat = currentChatId === item.id || (Boolean(item.urlId) && currentChatId === item.urlId);

    if (isOpenChat) {
      navigateToStudio();
    }

    return { status: 'deleted' };
  } finally {
    inFlightIds?.delete(item.id);
  }
}
