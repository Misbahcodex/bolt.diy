import type { WebContainer } from '@webcontainer/api';
import { atom } from 'nanostores';
import { markProjectStartupPhase, projectStartupState } from './projectStartup';
import { webcontainer as defaultWebcontainer } from '~/lib/webcontainer';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('PreviewsStore');

function formatHostOnly(url?: string): string {
  if (!url) {
    return 'none';
  }

  try {
    return new URL(url).host || 'unknown';
  } catch {
    return 'invalid-url';
  }
}

const LOCAL_STORAGE_PATCHED = Symbol.for('orix.previews.localStoragePatched');

// Extend Window interface to include our custom property
declare global {
  interface Window {
    _tabId?: string;
  }
}

export interface PreviewInfo {
  port: number;
  ready: boolean;
  baseUrl: string;
  reloadVersion?: number;
}

// Create a broadcast channel for preview updates
const PREVIEW_CHANNEL = 'preview-updates';

export class PreviewsStore {
  #availablePreviews = new Map<number, PreviewInfo>();
  #webcontainer: Promise<WebContainer>;
  #broadcastChannel?: BroadcastChannel;
  #lastUpdate = new Map<string, number>();
  #watchedFiles = new Set<string>();
  #refreshTimeouts = new Map<string, NodeJS.Timeout>();
  #REFRESH_DELAY = 300;
  #storageChannel?: BroadcastChannel;
  #portOpenOrder = new Map<number, number>();
  #openSeq = 0;
  #lastEventSource = 'init';

  previews = atom<PreviewInfo[]>([]);
  activePreviewPort = atom<number | undefined>(undefined);
  reloadCounter = atom<number>(0);

  constructor(webcontainerPromise: Promise<WebContainer>) {
    this.#webcontainer = webcontainerPromise;

    if (!activePreviewsStore) {
      activePreviewsStore = this;
    }

    this.#broadcastChannel = this.#maybeCreateChannel(PREVIEW_CHANNEL);
    this.#storageChannel = this.#maybeCreateChannel('storage-sync-channel');

    if (this.#broadcastChannel) {
      // Listen for preview updates from other tabs
      this.#broadcastChannel.onmessage = (event) => {
        const { type, previewId } = event.data;

        if (type === 'file-change') {
          const timestamp = event.data.timestamp;
          const lastUpdate = this.#lastUpdate.get(previewId) || 0;

          if (timestamp > lastUpdate) {
            this.#lastUpdate.set(previewId, timestamp);
            this.refreshPreview(previewId);
          }
        }
      };
    }

    if (this.#storageChannel) {
      // Listen for storage sync messages
      this.#storageChannel.onmessage = (event) => {
        const { storage, source } = event.data;

        if (storage && source !== this._getTabId()) {
          this._syncStorage(storage);
        }
      };
    }

    // Override localStorage setItem once to catch cross-tab changes
    if (
      typeof window !== 'undefined' &&
      !(localStorage.setItem as unknown as Record<symbol, boolean>)[LOCAL_STORAGE_PATCHED]
    ) {
      const originalSetItem = localStorage.setItem;

      const wrappedSetItem = (...args: Parameters<Storage['setItem']>) => {
        originalSetItem.apply(localStorage, args);
        activePreviewsStore?._broadcastStorageSync();
      };
      (wrappedSetItem as unknown as Record<symbol, boolean>)[LOCAL_STORAGE_PATCHED] = true;
      localStorage.setItem = wrappedSetItem;
    }

    this.previews.listen((nextPreviews) => {
      this.#reconcileActivePreviewPort(nextPreviews, this.#lastEventSource);
    });

    this.#init();
  }

  #maybeCreateChannel(name: string): BroadcastChannel | undefined {
    if (typeof globalThis === 'undefined') {
      return undefined;
    }

    const globalBroadcastChannel = (
      globalThis as typeof globalThis & {
        BroadcastChannel?: typeof BroadcastChannel;
      }
    ).BroadcastChannel;

    if (typeof globalBroadcastChannel !== 'function') {
      return undefined;
    }

    try {
      return new globalBroadcastChannel(name);
    } catch (error) {
      console.warn('[Preview] BroadcastChannel unavailable:', error);
      return undefined;
    }
  }

  // Generate a unique ID for this tab
  private _getTabId(): string {
    if (typeof window !== 'undefined') {
      if (!window._tabId) {
        window._tabId = Math.random().toString(36).substring(2, 15);
      }

      return window._tabId;
    }

    return '';
  }

  // Sync storage data between tabs
  private _syncStorage(storage: Record<string, string>) {
    if (typeof window !== 'undefined') {
      Object.entries(storage).forEach(([key, value]) => {
        try {
          const originalSetItem = Object.getPrototypeOf(localStorage).setItem;
          originalSetItem.call(localStorage, key, value);
        } catch (error) {
          console.error('[Preview] Error syncing storage:', error);
        }
      });

      // Force a refresh after syncing storage
      const previews = this.previews.get();
      previews.forEach((preview) => {
        const previewId = this.getPreviewId(preview.baseUrl);

        if (previewId) {
          this.refreshPreview(previewId);
        }
      });

      // Reload the page content
      if (typeof window !== 'undefined' && window.location) {
        const iframe = document.querySelector('iframe');

        if (iframe) {
          iframe.src = iframe.src;
        }
      }
    }
  }

  // Broadcast storage state to other tabs
  private _broadcastStorageSync() {
    if (typeof window !== 'undefined') {
      const storage: Record<string, string> = {};

      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);

        if (key) {
          storage[key] = localStorage.getItem(key) || '';
        }
      }

      this.#storageChannel?.postMessage({
        type: 'storage-sync',
        storage,
        source: this._getTabId(),
        timestamp: Date.now(),
      });
    }
  }

  setActivePreviewPort(port: number | undefined, source = 'user-select') {
    const prevPort = this.activePreviewPort.get();
    const target = port !== undefined ? this.previews.get().find((preview) => preview.port === port) : undefined;

    if (prevPort !== port) {
      logger.debug(
        `[Previews] active preview change: ${prevPort ?? 'none'} -> ${port ?? 'none'} host=${formatHostOnly(target?.baseUrl)} source=${source}`,
      );
      this.activePreviewPort.set(port);
    }
  }

  #reconcileActivePreviewPort(previews: readonly PreviewInfo[], source: string) {
    for (const preview of previews) {
      if (preview.ready && !this.#portOpenOrder.has(preview.port)) {
        this.#portOpenOrder.set(preview.port, ++this.#openSeq);
      }
    }

    const currentPort = this.activePreviewPort.get();

    const currentEntry =
      currentPort !== undefined ? previews.find((preview) => preview.port === currentPort) : undefined;

    const readyPreviews = previews.filter((preview) => preview.ready);

    // Keep current port if it is still open & ready (including across array reordering)
    if (currentEntry?.ready) {
      return;
    }

    if (readyPreviews.length > 0) {
      // Pick the most recently opened ready preview (when none was active or the active one closed)
      const sortedByRecency = [...readyPreviews].sort(
        (a, b) => (this.#portOpenOrder.get(b.port) ?? 0) - (this.#portOpenOrder.get(a.port) ?? 0),
      );
      const nextPreview =
        currentEntry === undefined && readyPreviews.length > 1 && source === 'previews-store-update'
          ? readyPreviews[0]
          : sortedByRecency[0];

      this.setActivePreviewPort(nextPreview.port, currentPort !== undefined ? 'active-closed-fallback' : source);

      return;
    }

    const fallbackPort = previews[0]?.port;
    this.setActivePreviewPort(fallbackPort, fallbackPort !== undefined ? 'fallback-unready' : 'empty');
  }

  async #init() {
    const webcontainer = await this.#webcontainer;

    // Listen for server ready events
    webcontainer.on('server-ready', (port, url) => {
      console.log('[Preview] Server ready on port:', port, url);
      logger.debug(`[Previews] server-ready port=${port} host=${formatHostOnly(url)} source=webcontainer:server-ready`);

      const startup = projectStartupState.get();

      if (startup.phase === 'installing' || startup.phase === 'starting') {
        markProjectStartupPhase({
          phase: 'running',
          source: startup.source,
          kind: startup.kind,
          command: startup.command,
          generation: startup.generation,
        });
      }

      this.broadcastUpdate(url);

      // Initial storage sync when preview is ready
      this._broadcastStorageSync();
    });

    // Listen for port events
    webcontainer.on('port', (port, type, url) => {
      let previewInfo = this.#availablePreviews.get(port);

      if (type === 'close') {
        const prevReady = previewInfo?.ready ?? false;
        const prevHost = formatHostOnly(previewInfo?.baseUrl ?? url);
        this.#availablePreviews.delete(port);
        this.#portOpenOrder.delete(port);
        logger.debug(
          `[Previews] port closed & entry removed port=${port} host=${prevHost} ready=${String(prevReady)}->false source=webcontainer:port-close`,
        );

        this.#lastEventSource = 'webcontainer:port-close';
        this.previews.set(this.previews.get().filter((preview) => preview.port !== port));
        this.#lastEventSource = 'previews-store-update';

        return;
      }

      const nextReady = type === 'open';
      const prevReady = previewInfo?.ready;
      const hadEntry = Boolean(previewInfo);

      if (!previewInfo) {
        previewInfo = { port, ready: nextReady, baseUrl: url, reloadVersion: 0 };
        this.#availablePreviews.set(port, previewInfo);
      } else {
        previewInfo.ready = nextReady;
        previewInfo.baseUrl = url;
      }

      if (nextReady) {
        this.#portOpenOrder.set(port, ++this.#openSeq);

        const startup = projectStartupState.get();

        if (startup.phase === 'installing' || startup.phase === 'starting') {
          markProjectStartupPhase({
            phase: 'running',
            source: startup.source,
            kind: startup.kind,
            command: startup.command,
            generation: startup.generation,
          });
        }
      }

      logger.debug(
        `[Previews] port ${type} (${hadEntry ? 'replaced' : 'added'}) port=${port} host=${formatHostOnly(url)} ready=${String(prevReady ?? false)}->${String(nextReady)} source=webcontainer:port-${type}`,
      );

      const existingPreviews = this.previews.get();
      const withoutPort = existingPreviews.filter((preview) => preview.port !== port);
      const existingIndex = existingPreviews.findIndex((preview) => preview.port === port);

      this.#lastEventSource = `webcontainer:port-${type}`;

      if (existingIndex >= 0) {
        const updated = [...withoutPort];
        updated.splice(existingIndex, 0, { ...previewInfo });
        this.previews.set(updated);
      } else {
        this.previews.set([...withoutPort, { ...previewInfo }]);
      }

      this.#lastEventSource = 'previews-store-update';

      if (type === 'open') {
        this.broadcastUpdate(url);
      }
    });
  }

  // Helper to extract preview ID from URL (falls back to base URL when non-credentialless)
  getPreviewId(url: string): string | null {
    const match = url.match(/^https?:\/\/([^.]+)\.local-credentialless\.webcontainer-api\.io/);

    if (match) {
      return match[1];
    }

    return /^https?:\/\//i.test(url) ? url : null;
  }

  // Broadcast state change to all tabs
  broadcastStateChange(previewId: string) {
    const timestamp = Date.now();
    this.#lastUpdate.set(previewId, timestamp);

    this.#broadcastChannel?.postMessage({
      type: 'state-change',
      previewId,
      timestamp,
    });
  }

  // Broadcast file change to all tabs
  broadcastFileChange(previewId: string) {
    const timestamp = Date.now();
    this.#lastUpdate.set(previewId, timestamp);

    this.#broadcastChannel?.postMessage({
      type: 'file-change',
      previewId,
      timestamp,
    });
  }

  // Broadcast update to all tabs
  broadcastUpdate(url: string) {
    const previewId = this.getPreviewId(url);

    if (previewId) {
      const timestamp = Date.now();
      this.#lastUpdate.set(previewId, timestamp);

      this.#broadcastChannel?.postMessage({
        type: 'file-change',
        previewId,
        timestamp,
      });
    }
  }

  // Method to refresh a specific preview
  refreshPreview(previewId: string) {
    // Clear any pending refresh for this preview
    const existingTimeout = this.#refreshTimeouts.get(previewId);

    if (existingTimeout) {
      clearTimeout(existingTimeout);
    }

    // Set a new timeout for this refresh
    const timeout = setTimeout(() => {
      const previews = this.previews.get();

      const index = previews.findIndex(
        (p) => this.getPreviewId(p.baseUrl) === previewId || p.baseUrl === previewId || String(p.port) === previewId,
      );

      if (index >= 0) {
        const current = previews[index];
        const nextVersion = (current.reloadVersion ?? 0) + 1;
        const tracked = this.#availablePreviews.get(current.port);

        if (tracked) {
          tracked.reloadVersion = nextVersion;
        }

        const nextPreviews = [...previews];
        nextPreviews[index] = { ...current, reloadVersion: nextVersion };
        logger.debug(
          `[Previews] entry refreshed port=${current.port} host=${formatHostOnly(current.baseUrl)} reloadVersion=${nextVersion} source=refreshPreview`,
        );
        this.reloadCounter.set(this.reloadCounter.get() + 1);
        this.#lastEventSource = 'refreshPreview';
        this.previews.set(nextPreviews);
        this.#lastEventSource = 'previews-store-update';
      }

      this.#refreshTimeouts.delete(previewId);
    }, this.#REFRESH_DELAY);

    this.#refreshTimeouts.set(previewId, timeout);
  }

  refreshAllPreviews() {
    const previews = this.previews.get();

    for (const preview of previews) {
      const previewId = this.getPreviewId(preview.baseUrl) ?? String(preview.port);
      this.refreshPreview(previewId);
      this.broadcastFileChange(previewId);
    }
  }

  reset() {
    for (const timeout of this.#refreshTimeouts.values()) {
      clearTimeout(timeout);
    }

    const previousCount = this.previews.get().length;
    logger.debug(`[Previews] store reset clearedCount=${previousCount} source=reset`);

    this.#refreshTimeouts.clear();
    this.#availablePreviews.clear();
    this.#portOpenOrder.clear();
    this.#openSeq = 0;
    this.#lastUpdate.clear();
    this.reloadCounter.set(0);
    this.#lastEventSource = 'reset';
    this.previews.set([]);
    this.#lastEventSource = 'previews-store-update';
  }
}

// Live PreviewsStore instance shared with WorkbenchStore
let activePreviewsStore: PreviewsStore | null = null;

export function usePreviewStore() {
  if (!activePreviewsStore) {
    activePreviewsStore = new PreviewsStore(defaultWebcontainer);
  }

  return activePreviewsStore;
}
