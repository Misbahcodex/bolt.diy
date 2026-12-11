// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrixSidebar } from './OrixSidebar';
import type { ChatHistoryItem } from '~/lib/persistence';
import type { CloudProjectSummary } from '~/lib/persistence/cloudSync';

const persistenceState = vi.hoisted(() => ({
  db: { name: 'mock-idb' } as IDBDatabase | undefined,
  localChats: [] as ChatHistoryItem[],
  cloudConfigured: true,
  cloudProjects: [] as CloudProjectSummary[],
  currentChatId: undefined as string | undefined,
  deleteById: vi.fn<(database: IDBDatabase, id: string) => Promise<void>>(),
  getAll: vi.fn<(database: IDBDatabase) => Promise<ChatHistoryItem[]>>(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('react-router', () => ({
  Link: ({ to, children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
  Form: ({ children, ...props }: React.FormHTMLAttributes<HTMLFormElement>) => <form {...props}>{children}</form>,
}));

vi.mock('react-toastify', () => ({
  toast: {
    success: persistenceState.toastSuccess,
    error: persistenceState.toastError,
  },
}));

vi.mock('~/lib/persistence', () => ({
  get db() {
    return persistenceState.db;
  },
  deleteById: (database: IDBDatabase, id: string) => persistenceState.deleteById(database, id),
  getAll: (database: IDBDatabase) => persistenceState.getAll(database),
  chatId: {
    get: () => persistenceState.currentChatId,
    subscribe: () => () => undefined,
    listen: () => () => undefined,
  },
}));

vi.mock('~/lib/persistence/cloudSync', () => ({
  fetchCloudProjects: vi.fn(async () => ({
    configured: persistenceState.cloudConfigured,
    projects: persistenceState.cloudProjects,
  })),
  deleteCloudProject: vi.fn(async (id: string) => {
    const res = await fetch(`/api/projects/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      credentials: 'same-origin',
    });

    return res.ok;
  }),
}));

vi.mock('~/lib/stores/credits', async (importOriginal) => {
  const original = await importOriginal<typeof import('~/lib/stores/credits')>();

  return {
    ...original,
    fetchCreditsSummary: vi.fn(async () => undefined),
  };
});

async function openHistoryAndClickDelete(description: string) {
  const historyBtn = screen.getByRole('button', { name: 'History' });
  fireEvent.click(historyBtn);

  await screen.findByText(description);

  const deleteTrigger = screen.getByTitle('Delete chat');
  fireEvent.click(deleteTrigger);

  const confirmBtn = await screen.findByRole('button', { name: 'Delete' });

  return confirmBtn;
}

describe('OrixSidebar chat delete', () => {
  const originalFetch = globalThis.fetch;
  const originalLocation = window.location;

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();

    persistenceState.db = { name: 'mock-idb' } as IDBDatabase;
    persistenceState.cloudConfigured = true;
    persistenceState.currentChatId = undefined;
    persistenceState.localChats = [
      {
        id: 'local-1',
        urlId: 'url-1',
        description: 'Demo App',
        messages: [],
        timestamp: '2026-12-11T00:00:00.000Z',
      },
    ];
    persistenceState.cloudProjects = [
      {
        id: 'cloud-uuid-1',
        localId: 'local-1',
        urlId: 'url-1',
        title: 'Demo App',
        description: 'Demo App',
        version: 1,
        updatedAt: '2026-12-11T00:00:00.000Z',
      },
    ];

    persistenceState.getAll.mockImplementation(async () => [...persistenceState.localChats]);
    persistenceState.deleteById.mockImplementation(async (_database, id) => {
      persistenceState.localChats = persistenceState.localChats.filter((c) => c.id !== id);
    });

    Object.defineProperty(window, 'location', {
      configurable: true,
      writable: true,
      value: {
        ...originalLocation,
        href: '/chat/url-1',
        pathname: '/chat/url-1',
      },
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    Object.defineProperty(window, 'location', {
      configurable: true,
      writable: true,
      value: originalLocation,
    });
    localStorage.clear();
  });

  it('awaits cloud delete before local delete and before navigation', async () => {
    persistenceState.currentChatId = 'local-1';

    let resolveCloudDelete!: (res: Response) => void;

    const cloudDeletePromise = new Promise<Response>((resolve) => {
      resolveCloudDelete = resolve;
    });

    const events: string[] = [];

    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('/api/projects/') && init?.method === 'DELETE') {
        events.push('cloud_start');

        const res = await cloudDeletePromise;
        events.push('cloud_end');

        return res;
      }

      return new Response('{}', { status: 200 });
    });
    globalThis.fetch = fetchSpy as typeof fetch;

    persistenceState.deleteById.mockImplementationOnce(async (_database, id) => {
      events.push('local_delete');
      persistenceState.localChats = persistenceState.localChats.filter((c) => c.id !== id);
    });

    render(<OrixSidebar collapsed={false} />);

    const confirmBtn = await openHistoryAndClickDelete('Demo App');

    fireEvent.click(confirmBtn);

    await waitFor(() => expect(events).toEqual(['cloud_start']));
    expect(persistenceState.deleteById).not.toHaveBeenCalled();
    expect(window.location.href).toBe('/chat/url-1');

    persistenceState.cloudProjects = [];
    resolveCloudDelete(new Response(JSON.stringify({ deleted: true }), { status: 200 }));

    await waitFor(() => expect(persistenceState.deleteById).toHaveBeenCalledWith(persistenceState.db, 'local-1'));
    await waitFor(() => expect(window.location.href).toBe('/studio'));

    expect(events).toEqual(['cloud_start', 'cloud_end', 'local_delete']);
    expect(persistenceState.toastSuccess).toHaveBeenCalledWith('Chat deleted');
  });

  it('keeps local data, keeps list entry, shows error toast, and does not navigate on cloud failure', async () => {
    persistenceState.currentChatId = 'local-1';
    localStorage.setItem('snapshot:local-1', '{"files":{}}');

    globalThis.fetch = vi.fn(async () => {
      return new Response(JSON.stringify({ error: true, message: 'DB unavailable' }), { status: 500 });
    }) as typeof fetch;

    render(<OrixSidebar collapsed={false} />);

    const confirmBtn = await openHistoryAndClickDelete('Demo App');

    fireEvent.click(confirmBtn);

    await waitFor(() => expect(persistenceState.toastError).toHaveBeenCalled());

    expect(persistenceState.toastError.mock.calls[0]?.[0]).toMatch(/couldn't delete this chat from the cloud/i);
    expect(persistenceState.deleteById).not.toHaveBeenCalled();
    expect(localStorage.getItem('snapshot:local-1')).toBe('{"files":{}}');
    expect(screen.getByText('Demo App')).toBeTruthy();
    expect(window.location.href).toBe('/chat/url-1');
    expect(persistenceState.toastSuccess).not.toHaveBeenCalled();
  });

  it('treats cloud 404 (not found / local-only chat) as success', async () => {
    persistenceState.currentChatId = 'local-1';

    globalThis.fetch = vi.fn(async () => {
      return new Response(JSON.stringify({ error: true, message: 'Project not found.' }), { status: 404 });
    }) as typeof fetch;

    render(<OrixSidebar collapsed={false} />);

    const confirmBtn = await openHistoryAndClickDelete('Demo App');

    fireEvent.click(confirmBtn);

    await waitFor(() => expect(persistenceState.deleteById).toHaveBeenCalledWith(persistenceState.db, 'local-1'));
    await waitFor(() => expect(window.location.href).toBe('/studio'));

    expect(persistenceState.toastError).not.toHaveBeenCalled();
    expect(persistenceState.toastSuccess).toHaveBeenCalledWith('Chat deleted');
  });

  it('still deletes cloud-only entries without throwing when db is undefined', async () => {
    persistenceState.db = undefined;
    persistenceState.localChats = [];
    persistenceState.cloudProjects = [
      {
        id: 'cloud-only-uuid',
        localId: 'cloud-only-local',
        urlId: 'cloud-only-url',
        title: 'Cloud Only App',
        description: 'Cloud Only App',
        version: 1,
        updatedAt: '2026-12-11T00:00:00.000Z',
      },
    ];
    localStorage.setItem('snapshot:cloud-only-local', '{"files":{}}');
    localStorage.setItem('snapshot:cloud-only-url', '{"files":{}}');

    const deleteCalls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes('/api/projects/') && init?.method === 'DELETE') {
        deleteCalls.push(url);
        persistenceState.cloudProjects = [];

        return new Response(JSON.stringify({ deleted: true }), { status: 200 });
      }

      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    render(<OrixSidebar collapsed={false} />);

    const confirmBtn = await openHistoryAndClickDelete('Cloud Only App');

    fireEvent.click(confirmBtn);

    await waitFor(() => expect(deleteCalls).toHaveLength(1));
    await waitFor(() => expect(persistenceState.toastSuccess).toHaveBeenCalledWith('Chat deleted'));

    expect(persistenceState.deleteById).not.toHaveBeenCalled();
    expect(localStorage.getItem('snapshot:cloud-only-local')).toBeNull();
    expect(localStorage.getItem('snapshot:cloud-only-url')).toBeNull();
    expect(persistenceState.toastError).not.toHaveBeenCalled();
  });

  it('removes snapshot:<id> and snapshot:<urlId> keys from localStorage', async () => {
    localStorage.setItem('snapshot:local-1', '{"files":{}}');
    localStorage.setItem('snapshot:url-1', '{"files":{}}');

    globalThis.fetch = vi.fn(async () => {
      persistenceState.cloudProjects = [];

      return new Response(JSON.stringify({ deleted: true }), { status: 200 });
    }) as typeof fetch;

    render(<OrixSidebar collapsed={false} />);

    const confirmBtn = await openHistoryAndClickDelete('Demo App');

    fireEvent.click(confirmBtn);

    await waitFor(() => expect(persistenceState.deleteById).toHaveBeenCalledWith(persistenceState.db, 'local-1'));
    expect(localStorage.getItem('snapshot:local-1')).toBeNull();
    expect(localStorage.getItem('snapshot:url-1')).toBeNull();
  });

  it('ignores double-clicks so an in-flight delete only triggers once', async () => {
    let resolveDelete!: (res: Response) => void;

    const pendingDelete = new Promise<Response>((resolve) => {
      resolveDelete = resolve;
    });

    let deleteRequestCount = 0;
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'DELETE') {
        deleteRequestCount++;

        return pendingDelete;
      }

      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    render(<OrixSidebar collapsed={false} />);

    const confirmBtn = await openHistoryAndClickDelete('Demo App');

    // Rapid double-click on dialog confirmation
    fireEvent.click(confirmBtn);
    fireEvent.click(confirmBtn);

    // Also try clicking the row delete button while the first delete is still in flight
    const rowDeleteBtn = screen.getByTitle('Deleting chat...') as HTMLButtonElement;
    expect(rowDeleteBtn.disabled).toBe(true);
    fireEvent.click(rowDeleteBtn);

    await waitFor(() => expect(deleteRequestCount).toBe(1));

    persistenceState.cloudProjects = [];
    resolveDelete(new Response(JSON.stringify({ deleted: true }), { status: 200 }));

    await waitFor(() => expect(persistenceState.deleteById).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(persistenceState.toastSuccess).toHaveBeenCalledWith('Chat deleted'));
    expect(deleteRequestCount).toBe(1);
  });
});
