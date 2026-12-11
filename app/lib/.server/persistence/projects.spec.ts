import type { User } from '@supabase/supabase-js';
import { createStaticHandler, RouterContextProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as adminModule from '~/lib/.server/supabase/admin';
import { createSupabaseCookieAdapter } from '~/lib/.server/supabase/cookies';
import * as serverModule from '~/lib/.server/supabase/server';
import {
  base64ToUint8Array,
  exportSnapshotToZip,
  importSnapshotFromZip,
  uint8ArrayToBase64,
} from '~/lib/persistence/snapshotZip';
import * as projectsRoute from '~/routes/api.projects';
import * as projectDetailRoute from '~/routes/api.projects.$id';
import * as projectsSyncRoute from '~/routes/api.projects.sync';

const userA: User = {
  id: 'usr_a_1111-1111-4111-8111-111111111111',
  app_metadata: {},
  user_metadata: {},
  aud: 'authenticated',
  created_at: '2026-12-01T00:00:00.000Z',
  email: 'alice@orix.studio',
  email_confirmed_at: '2026-12-01T00:01:00.000Z',
};

const userB: User = {
  id: 'usr_b_2222-2222-4222-8222-222222222222',
  app_metadata: {},
  user_metadata: {},
  aud: 'authenticated',
  created_at: '2026-12-01T00:00:00.000Z',
  email: 'bob@orix.studio',
  email_confirmed_at: '2026-12-01T00:01:00.000Z',
};

function createTestContext() {
  return Object.assign(new RouterContextProvider(), {
    clientAddress: '127.0.0.1',
    cloudflare: {
      env: {
        SUPABASE_URL: 'https://orixproj.supabase.co',
        SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.anon-test-key',
        SUPABASE_SERVICE_ROLE_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.service-role-test-key',
      },
    },
  });
}

function createInMemoryCloudStore() {
  const projects = new Map<string, Record<string, unknown>>();
  const conversations = new Map<string, Record<string, unknown>>();
  const messages = new Map<string, Array<Record<string, unknown>>>();
  const storageObjects = new Map<string, Uint8Array>();
  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];

  let nextRpcError: string | null = null;
  let onBeforeProjectInsert: ((payload: Record<string, unknown>) => void) | null = null;

  const matchesEq = (row: Record<string, unknown>, filters: Array<[string, unknown]>) => {
    return filters.every(([col, val]) => {
      if (col === 'metadata->>urlId') {
        return (row.metadata as Record<string, unknown> | undefined)?.urlId === val;
      }

      if (col === 'metadata->>localId') {
        return (row.metadata as Record<string, unknown> | undefined)?.localId === val;
      }

      return row[col] === val;
    });
  };

  const hasDuplicateProjectKey = (payload: Record<string, unknown>): string | null => {
    const userId = String(payload.user_id ?? '');
    const meta = (payload.metadata as Record<string, unknown> | undefined) ?? {};
    const localId = typeof meta.localId === 'string' ? meta.localId : null;
    const urlId = typeof meta.urlId === 'string' ? meta.urlId : null;

    for (const row of projects.values()) {
      if (String(row.user_id ?? '') !== userId) {
        continue;
      }

      const rowMeta = (row.metadata as Record<string, unknown> | undefined) ?? {};

      if (localId && rowMeta.localId === localId) {
        return 'duplicate key value violates unique constraint "uq_projects_user_local_id"';
      }

      if (urlId && rowMeta.urlId === urlId) {
        return 'duplicate key value violates unique constraint "uq_projects_user_url_id"';
      }
    }

    return null;
  };

  const buildSelectChain = (tableMap: Map<string, Record<string, unknown>>, filters: Array<[string, unknown]> = []) => {
    const queryObj = {
      eq: (col: string, val: unknown) => buildSelectChain(tableMap, [...filters, [col, val]]),
      order: () => queryObj,
      limit: () => queryObj,
      maybeSingle: async () => {
        const hit = [...tableMap.values()].find((r) => matchesEq(r, filters)) ?? null;
        return { data: hit, error: null };
      },
      single: async () => {
        const hit = [...tableMap.values()].find((r) => matchesEq(r, filters)) ?? null;
        return { data: hit, error: hit ? null : { message: 'Not found' } };
      },
      then: (resolve: (val: unknown) => void) => {
        const hits = [...tableMap.values()].filter((r) => matchesEq(r, filters));
        resolve({ data: hits, error: null });
      },
    };
    return queryObj;
  };

  const client = {
    storage: {
      from: (_bucket: string) => ({
        upload: async (path: string, bytes: Uint8Array) => {
          storageObjects.set(path, bytes);
          return { data: { path }, error: null };
        },
        download: async (path: string) => {
          const bytes = storageObjects.get(path);

          if (!bytes) {
            return { data: null, error: { message: 'Object not found' } };
          }

          return {
            data: { arrayBuffer: async () => bytes.slice().buffer },
            error: null,
          };
        },
        remove: async (paths: string[]) => {
          paths.forEach((p) => storageObjects.delete(p));
          return { data: null, error: null };
        },
      }),
    },
    from: (table: string) => {
      if (table === 'projects' || table === 'conversations') {
        const targetMap = table === 'projects' ? projects : conversations;
        return {
          select: () => buildSelectChain(targetMap),
          insert: (payload: Record<string, unknown>) => {
            if (table === 'projects' && onBeforeProjectInsert) {
              const hook = onBeforeProjectInsert;
              onBeforeProjectInsert = null;
              hook(payload);
            }

            if (table === 'projects') {
              const dupMessage = hasDuplicateProjectKey(payload);

              if (dupMessage) {
                return {
                  select: () => ({
                    single: async () => ({ data: null, error: { code: '23505', message: dupMessage } }),
                  }),
                };
              }
            }

            const id = String(payload.id ?? crypto.randomUUID());

            const row = {
              ...payload,
              id,
              created_at: '2026-12-02T00:00:00.000Z',
              updated_at: '2026-12-02T00:00:00.000Z',
            };
            targetMap.set(id, row);

            return {
              select: () => ({
                single: async () => ({ data: row, error: null }),
              }),
            };
          },
          update: (patch: Record<string, unknown>) => {
            const buildUpdateChain = (filters: Array<[string, unknown]>) => ({
              eq: (col: string, val: unknown) => buildUpdateChain([...filters, [col, val]]),
              select: () => ({
                maybeSingle: async () => {
                  const hit = [...targetMap.values()].find((r) => matchesEq(r, filters));

                  if (!hit) {
                    return { data: null, error: null };
                  }

                  const updated = { ...hit, ...patch, updated_at: new Date().toISOString() };
                  targetMap.set(String(hit.id), updated);

                  return { data: updated, error: null };
                },
                single: async () => {
                  const hit = [...targetMap.values()].find((r) => matchesEq(r, filters));

                  if (!hit) {
                    return { data: null, error: { message: 'Not found' } };
                  }

                  const updated = { ...hit, ...patch, updated_at: new Date().toISOString() };
                  targetMap.set(String(hit.id), updated);

                  return { data: updated, error: null };
                },
              }),
            });
            return buildUpdateChain([]);
          },
          delete: () => ({
            eq: (col1: string, val1: unknown) => ({
              eq: async (col2: string, val2: unknown) => {
                for (const [id, row] of targetMap.entries()) {
                  if (
                    matchesEq(row, [
                      [col1, val1],
                      [col2, val2],
                    ])
                  ) {
                    targetMap.delete(id);
                  }
                }
                return { error: null };
              },
            }),
          }),
        };
      }

      if (table === 'messages') {
        return {
          select: () => ({
            eq: (_col: string, convId: string) => ({
              order: async () => ({ data: messages.get(convId) ?? [], error: null }),
            }),
          }),
          delete: () => ({
            eq: async (_col: string, convId: string) => {
              messages.delete(convId);
              return { error: null };
            },
          }),
          insert: async (rows: Array<Record<string, unknown>>) => {
            for (const r of rows) {
              const cid = String(r.conversation_id);
              const list = messages.get(cid) ?? [];
              list.push({ id: crypto.randomUUID(), ...r });
              messages.set(cid, list);
            }
            return { error: null };
          },
        };
      }

      throw new Error(`Unexpected table: ${table}`);
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args });

      if (fn !== 'replace_conversation_messages') {
        return { data: null, error: { message: `Unknown RPC: ${fn}` } };
      }

      if (nextRpcError) {
        const message = nextRpcError;
        nextRpcError = null;

        return { data: null, error: { message } };
      }

      const convId = String(args.p_conversation_id ?? '');
      const ownerId = String(args.p_user_id ?? '');
      const conv = conversations.get(convId);

      if (!conv || String(conv.user_id) !== ownerId) {
        return { data: null, error: { message: 'Conversation not found or access denied' } };
      }

      const rows = args.p_messages;

      if (!Array.isArray(rows) || rows.length > 10_000) {
        return { data: null, error: { message: 'Invalid p_messages payload' } };
      }

      const inserted = rows.map((r) => {
        const entry = r as Record<string, unknown>;
        return {
          id: crypto.randomUUID(),
          conversation_id: convId,
          role: entry.role,
          parts: entry.parts,
          created_at: entry.created_at ?? new Date().toISOString(),
        };
      });

      messages.set(convId, inserted);

      return { data: inserted.length, error: null };
    },
  };

  return {
    client,
    projects,
    conversations,
    messages,
    storageObjects,
    rpcCalls,
    failNextRpc: (message: string) => {
      nextRpcError = message;
    },
    setOnBeforeProjectInsert: (fn: (payload: Record<string, unknown>) => void) => {
      onBeforeProjectInsert = fn;
    },
  };
}

describe('ORIX Cloud Persistence & Binary-Safe Snapshot Sync (S1-12..S1-14)', () => {
  let activeUser: User | null = userA;

  beforeEach(() => {
    activeUser = userA;
    vi.spyOn(serverModule, 'createServerSupabaseClient').mockImplementation((request: Request) => {
      const cookieAdapter = createSupabaseCookieAdapter(request);
      return {
        supabase: {
          auth: {
            getUser: async () =>
              activeUser
                ? { data: { user: activeUser }, error: null }
                : { data: { user: null }, error: { message: 'Auth session missing', status: 401 } },
          },
        } as never,
        headers: cookieAdapter.headers,
        cookieAdapter,
      };
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('exports and imports text and binary files safely while stripping node_modules and blocking traversal', async () => {
    const pngSignatureBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 255, 128]);

    const zipBytes = await exportSnapshotToZip(
      {
        '/home/project/src/App.tsx': { type: 'file', isBinary: false, content: 'export const App = () => "Hello";' },
        '/home/project/public/logo.png': {
          type: 'file',
          isBinary: true,
          content: uint8ArrayToBase64(pngSignatureBytes),
        },
        '/home/project/node_modules/pkg/index.js': { type: 'file', isBinary: false, content: 'ignored' },
        '/home/project/../../evil.txt': { type: 'file', isBinary: false, content: 'blocked' },
      },
      { chatIndex: 'msg_1', summary: 'Initial app' },
    );

    const restored = await importSnapshotFromZip(zipBytes);
    expect(restored.summary).toBe('Initial app');
    expect(restored.chatIndex).toBe('msg_1');
    expect(restored.files['/home/project/src/App.tsx']).toMatchObject({
      type: 'file',
      isBinary: false,
      content: 'export const App = () => "Hello";',
    });
    expect(restored.files['/home/project/public/logo.png']).toMatchObject({
      type: 'file',
      isBinary: true,
    });

    const restoredBinary = restored.files['/home/project/public/logo.png'];

    if (restoredBinary?.type === 'file') {
      expect(base64ToUint8Array(restoredBinary.content)).toEqual(pngSignatureBytes);
    }

    expect(restored.files['/home/project/node_modules/pkg/index.js']).toBeUndefined();
    expect(Object.keys(restored.files).some((k) => k.includes('evil.txt'))).toBe(false);
  });

  it('syncs, loads across devices, enforces strict ownership isolation, and detects 409 version conflicts', async () => {
    const cloud = createInMemoryCloudStore();
    vi.spyOn(adminModule, 'createServiceRoleSupabaseClient').mockReturnValue(cloud.client as never);

    const { queryRoute } = createStaticHandler([
      { path: '/api/projects', loader: projectsRoute.loader },
      { path: '/api/projects/sync', action: projectsSyncRoute.action },
      { path: '/api/projects/:id', loader: projectDetailRoute.loader, action: projectDetailRoute.action },
    ]);

    const zipBytes = await exportSnapshotToZip({
      '/home/project/index.html': { type: 'file', isBinary: false, content: '<h1>ORIX</h1>' },
    });

    // 1. User A syncs a new project
    const syncRes = (await queryRoute(
      new Request('https://orix.dev/api/projects/sync', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          'Sec-Fetch-Site': 'same-origin',
        },
        body: JSON.stringify({
          localId: 'chat-1',
          urlId: 'orix-demo',
          title: 'ORIX Demo',
          messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Create ORIX demo' }] }],
          snapshotZipBase64: uint8ArrayToBase64(zipBytes),
        }),
      }),
      { requestContext: createTestContext() },
    )) as Response;

    expect(syncRes.status).toBe(200);

    const syncJson = (await syncRes.json()) as { project: { id: string; version: number; storagePath: string } };
    expect(syncJson.project.version).toBe(1);
    expect(syncJson.project.storagePath).toBe(`${userA.id}/${syncJson.project.id}/latest.zip`);
    expect(cloud.storageObjects.has(syncJson.project.storagePath)).toBe(true);

    // 2. User A lists and reloads project (simulating fresh device)
    const listRes = (await queryRoute(new Request('https://orix.dev/api/projects'), {
      requestContext: createTestContext(),
    })) as Response;
    expect(listRes.status).toBe(200);
    await expect(listRes.json()).resolves.toMatchObject({
      configured: true,
      projects: [{ id: syncJson.project.id, title: 'ORIX Demo' }],
    });

    const loadRes = (await queryRoute(new Request('https://orix.dev/api/projects/orix-demo'), {
      requestContext: createTestContext(),
    })) as Response;
    expect(loadRes.status).toBe(200);

    const loaded = (await loadRes.json()) as { messages: Array<{ role: string }>; snapshotZipBase64: string };
    expect(loaded.messages).toHaveLength(1);

    const unzipped = await importSnapshotFromZip(base64ToUint8Array(loaded.snapshotZipBase64));
    expect(unzipped.files['/home/project/index.html']).toMatchObject({ content: '<h1>ORIX</h1>' });

    // 3. Stale expectedVersion returns 409 Conflict
    const v2Res = (await queryRoute(
      new Request('https://orix.dev/api/projects/sync', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          'Sec-Fetch-Site': 'same-origin',
        },
        body: JSON.stringify({
          localId: 'chat-1',
          urlId: 'orix-demo',
          title: 'ORIX Demo v2',
          expectedVersion: 1,
          messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Updated' }] }],
        }),
      }),
      { requestContext: createTestContext() },
    )) as Response;
    expect(v2Res.status).toBe(200);

    const conflictRes = (await queryRoute(
      new Request('https://orix.dev/api/projects/sync', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          'Sec-Fetch-Site': 'same-origin',
        },
        body: JSON.stringify({
          localId: 'chat-1',
          urlId: 'orix-demo',
          title: 'Stale client overwrite attempt',
          expectedVersion: 1,
          messages: [],
        }),
      }),
      { requestContext: createTestContext() },
    )) as Response;
    expect(conflictRes.status).toBe(409);

    // 4. User B cannot list, load, or delete User A's project
    activeUser = userB;

    const userBList = (await queryRoute(new Request('https://orix.dev/api/projects'), {
      requestContext: createTestContext(),
    })) as Response;
    await expect(userBList.json()).resolves.toMatchObject({ projects: [] });

    const userBLoad = (await queryRoute(new Request(`https://orix.dev/api/projects/${syncJson.project.id}`), {
      requestContext: createTestContext(),
    })) as Response;
    expect(userBLoad.status).toBe(404);

    const userBDelete = (await queryRoute(
      new Request(`https://orix.dev/api/projects/${syncJson.project.id}`, {
        method: 'DELETE',
        headers: { Origin: 'https://orix.dev', 'Sec-Fetch-Site': 'same-origin' },
      }),
      { requestContext: createTestContext() },
    )) as Response;
    expect(userBDelete.status).toBe(404);

    // 5. Unauthenticated requests return 401
    activeUser = null;

    const unauthRes = (await queryRoute(new Request('https://orix.dev/api/projects'), {
      requestContext: createTestContext(),
    })) as Response;
    expect(unauthRes.status).toBe(401);
  });

  it('replaces messages atomically via replace_conversation_messages RPC and preserves old messages + version when RPC fails', async () => {
    const cloud = createInMemoryCloudStore();
    vi.spyOn(adminModule, 'createServiceRoleSupabaseClient').mockReturnValue(cloud.client as never);

    const { queryRoute } = createStaticHandler([
      { path: '/api/projects/sync', action: projectsSyncRoute.action },
      { path: '/api/projects/:id', loader: projectDetailRoute.loader },
    ]);

    const firstRes = (await queryRoute(
      new Request('https://orix.dev/api/projects/sync', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          'Sec-Fetch-Site': 'same-origin',
        },
        body: JSON.stringify({
          localId: 'atomic-chat-1',
          urlId: 'atomic-demo',
          title: 'Atomic Sync',
          messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Original prompt' }] }],
        }),
      }),
      { requestContext: createTestContext() },
    )) as Response;
    expect(firstRes.status).toBe(200);

    const firstJson = (await firstRes.json()) as { project: { id: string; version: number; conversationId: string } };
    expect(firstJson.project.version).toBe(1);

    // Next sync uses RPC; verify RPC was invoked on first sync too
    expect(cloud.rpcCalls.some((c) => c.fn === 'replace_conversation_messages')).toBe(true);

    // Simulate atomic RPC failure on v2 sync
    cloud.failNextRpc('simulated insert constraint failure');

    const failedRes = (await queryRoute(
      new Request('https://orix.dev/api/projects/sync', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          'Sec-Fetch-Site': 'same-origin',
        },
        body: JSON.stringify({
          localId: 'atomic-chat-1',
          urlId: 'atomic-demo',
          title: 'Atomic Sync v2',
          expectedVersion: 1,
          messages: [
            { id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Original prompt' }] },
            { id: 'm2', role: 'assistant', parts: [{ type: 'text', text: 'New reply' }] },
          ],
        }),
      }),
      { requestContext: createTestContext() },
    )) as Response;
    expect(failedRes.status).toBe(500);

    // Old messages must survive AND project version must remain at 1
    const storedProject = cloud.projects.get(firstJson.project.id);
    expect(storedProject?.version).toBe(1);

    const loadRes = (await queryRoute(new Request('https://orix.dev/api/projects/atomic-demo'), {
      requestContext: createTestContext(),
    })) as Response;
    expect(loadRes.status).toBe(200);

    const loaded = (await loadRes.json()) as {
      project: { version: number };
      messages: Array<{ id: string; parts: Array<{ text?: string }> }>;
    };
    expect(loaded.project.version).toBe(1);
    expect(loaded.messages).toHaveLength(1);
    expect(loaded.messages[0].parts[0].text).toBe('Original prompt');
  });

  it('recovers from a 23505 unique constraint race on insert and updates the single existing project', async () => {
    const cloud = createInMemoryCloudStore();
    vi.spyOn(adminModule, 'createServiceRoleSupabaseClient').mockReturnValue(cloud.client as never);

    const { queryRoute } = createStaticHandler([
      { path: '/api/projects/sync', action: projectsSyncRoute.action },
      { path: '/api/projects/:id', loader: projectDetailRoute.loader },
    ]);

    // Simulate another concurrent request inserting the same (userId, localId) right before our insert runs
    const racingProjectId = '11111111-1111-4111-8111-111111111999';
    cloud.setOnBeforeProjectInsert(() => {
      cloud.projects.set(racingProjectId, {
        id: racingProjectId,
        user_id: userA.id,
        title: 'Racing First Write',
        description: null,
        framework: 'vite',
        storage_path: null,
        version: 1,
        metadata: { localId: 'race-chat-1', urlId: 'race-demo' },
        created_at: '2026-12-11T00:00:00.000Z',
        updated_at: '2026-12-11T00:00:00.000Z',
      });
    });

    const res = (await queryRoute(
      new Request('https://orix.dev/api/projects/sync', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          'Sec-Fetch-Site': 'same-origin',
        },
        body: JSON.stringify({
          localId: 'race-chat-1',
          urlId: 'race-demo',
          title: 'Merged Second Write',
          messages: [{ id: 'm-race', role: 'user', parts: [{ type: 'text', text: 'Saved cleanly' }] }],
        }),
      }),
      { requestContext: createTestContext() },
    )) as Response;

    expect(res.status).toBe(200);

    const json = (await res.json()) as { project: { id: string; title: string; version: number } };
    expect(json.project.id).toBe(racingProjectId);
    expect(json.project.title).toBe('Merged Second Write');
    expect(json.project.version).toBe(2);
    expect(cloud.projects.size).toBe(1);

    const loadRes = (await queryRoute(new Request('https://orix.dev/api/projects/race-demo'), {
      requestContext: createTestContext(),
    })) as Response;
    expect(loadRes.status).toBe(200);

    const loaded = (await loadRes.json()) as { messages: Array<{ parts: Array<{ text?: string }> }> };
    expect(loaded.messages).toHaveLength(1);
    expect(loaded.messages[0].parts[0].text).toBe('Saved cleanly');
  });

  it('rejects replace_conversation_messages RPC when conversation belongs to another user', async () => {
    const cloud = createInMemoryCloudStore();
    vi.spyOn(adminModule, 'createServiceRoleSupabaseClient').mockReturnValue(cloud.client as never);

    const { queryRoute } = createStaticHandler([{ path: '/api/projects/sync', action: projectsSyncRoute.action }]);

    const createRes = (await queryRoute(
      new Request('https://orix.dev/api/projects/sync', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          'Sec-Fetch-Site': 'same-origin',
        },
        body: JSON.stringify({
          localId: 'owned-chat-1',
          title: 'Alice Owned',
          messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Alice secret' }] }],
        }),
      }),
      { requestContext: createTestContext() },
    )) as Response;
    expect(createRes.status).toBe(200);

    const { project } = (await createRes.json()) as { project: { conversationId: string } };

    // Calling the RPC as userB against userA's conversation must fail and leave messages untouched
    const crossTenantRpc = await cloud.client.rpc('replace_conversation_messages', {
      p_user_id: userB.id,
      p_conversation_id: project.conversationId,
      p_messages: [{ role: 'user', parts: [{ type: 'text', text: 'Overwritten by Bob' }] }],
    });
    expect(crossTenantRpc.error).not.toBeNull();
    expect(cloud.messages.get(project.conversationId)).toHaveLength(1);
    expect((cloud.messages.get(project.conversationId)?.[0].parts as Array<{ text?: string }>)[0].text).toBe(
      'Alice secret',
    );
  });
});
