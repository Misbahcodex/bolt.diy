import { execSync } from 'node:child_process';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

interface LocalSupabaseEnv {
  apiUrl: string;
  anonKey: string;
  serviceRoleKey: string;
}

function detectLocalSupabase(): LocalSupabaseEnv | null {
  try {
    const raw = execSync('npx supabase status -o json', {
      cwd: process.cwd(),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 45_000,
    });

    const jsonStart = raw.indexOf('{');

    if (jsonStart < 0) {
      return null;
    }

    const parsed = JSON.parse(raw.slice(jsonStart)) as Record<string, unknown>;
    const apiUrl = String(parsed.API_URL ?? parsed.api_url ?? '');
    const anonKey = String(parsed.ANON_KEY ?? parsed.anon_key ?? '');
    const serviceRoleKey = String(parsed.SERVICE_ROLE_KEY ?? parsed.service_role_key ?? '');

    if (!apiUrl || !anonKey || !serviceRoleKey) {
      return null;
    }

    const parsedUrl = new URL(apiUrl);

    if (parsedUrl.hostname !== '127.0.0.1' && parsedUrl.hostname !== 'localhost') {
      return null;
    }

    return { apiUrl, anonKey, serviceRoleKey };
  } catch {
    return null;
  }
}

const localSupabase = detectLocalSupabase();

if (!localSupabase) {
  console.warn(
    '[test:db] Skipping real-database project sync tests: local Supabase stack is not running. Start Docker Desktop, then run `npx supabase start` and `npx supabase db reset`.',
  );
}

describe.skipIf(!localSupabase)('Real Postgres tests: atomic project sync & unique indexes', () => {
  const env = localSupabase!;

  let serviceClient: SupabaseClient;
  let anonClient: SupabaseClient;
  let userAClient: SupabaseClient;
  let userAId = '';
  let userBId = '';

  const createdUserIds: string[] = [];

  async function createProjectAndConversation(ownerId: string, label: string) {
    const uniqueSuffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    const projRes = await serviceClient
      .from('projects')
      .insert({
        user_id: ownerId,
        title: `Project ${label}`,
        metadata: { localId: `${label}_local_${uniqueSuffix}`, urlId: `${label}_url_${uniqueSuffix}` },
      })
      .select('id')
      .single();

    expect(projRes.error).toBeNull();

    const projectId = String(projRes.data!.id);

    const convRes = await serviceClient
      .from('conversations')
      .insert({
        project_id: projectId,
        user_id: ownerId,
        title: `Thread ${label}`,
      })
      .select('id')
      .single();

    expect(convRes.error).toBeNull();

    return { projectId, conversationId: String(convRes.data!.id) };
  }

  beforeAll(async () => {
    serviceClient = createClient(env.apiUrl, env.serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    anonClient = createClient(env.apiUrl, env.anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const emailA = `proj_sync_a_${suffix}@orix.test`;
    const emailB = `proj_sync_b_${suffix}@orix.test`;
    const password = 'TestPassword_!12345';

    const { data: createdA, error: errA } = await serviceClient.auth.admin.createUser({
      email: emailA,
      password,
      email_confirm: true,
      user_metadata: { full_name: 'Sync DB User A' },
    });

    if (errA || !createdA.user) {
      throw new Error(`Failed to create user A: ${errA?.message}`);
    }

    userAId = createdA.user.id;
    createdUserIds.push(userAId);

    const { data: createdB, error: errB } = await serviceClient.auth.admin.createUser({
      email: emailB,
      password,
      email_confirm: true,
      user_metadata: { full_name: 'Sync DB User B' },
    });

    if (errB || !createdB.user) {
      throw new Error(`Failed to create user B: ${errB?.message}`);
    }

    userBId = createdB.user.id;
    createdUserIds.push(userBId);

    await serviceClient.rpc('ensure_user_account_and_credits', { p_user_id: userAId });
    await serviceClient.rpc('ensure_user_account_and_credits', { p_user_id: userBId });

    userAClient = createClient(env.apiUrl, env.anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { error: signInErr } = await userAClient.auth.signInWithPassword({ email: emailA, password });

    if (signInErr) {
      throw new Error(`Failed to sign in user A: ${signInErr.message}`);
    }
  });

  afterAll(async () => {
    if (!serviceClient) {
      return;
    }

    for (const uid of createdUserIds) {
      await serviceClient.from('projects').delete().eq('user_id', uid);
      await serviceClient.from('api_audit_logs').delete().eq('user_id', uid);
      await serviceClient.from('credit_reservations').delete().eq('user_id', uid);
      await serviceClient.from('chat_turns').delete().eq('user_id', uid);
      await serviceClient.from('credit_transactions').delete().eq('idempotency_key', `welcome_bonus_${uid}`);
      await serviceClient.from('credit_accounts').delete().eq('user_id', uid);
      await serviceClient.from('profiles').delete().eq('id', uid);
      await serviceClient.auth.admin.deleteUser(uid);
    }
  });

  it('(a) dedupe keeps all rows and strips localId/urlId from older duplicates', async () => {
    const olderId = '10000000-0000-4000-8000-000000000001';
    const tieLowerId = '10000000-0000-4000-8000-000000000002';
    const tieWinnerId = '10000000-0000-4000-8000-000000000009';
    const otherUserRowId = '20000000-0000-4000-8000-000000000001';

    const sampleRows = [
      {
        id: olderId,
        user_id: userAId,
        updated_at: '2026-12-01T10:00:00.000Z',
        metadata: { localId: 'dup-local', urlId: 'dup-url', preserveMe: 'older' },
      },
      {
        id: tieLowerId,
        user_id: userAId,
        updated_at: '2026-12-02T10:00:00.000Z',
        metadata: { localId: 'dup-local', urlId: 'dup-url', preserveMe: 'tie-loser' },
      },
      {
        id: tieWinnerId,
        user_id: userAId,
        updated_at: '2026-12-02T10:00:00.000Z',
        metadata: { localId: 'dup-local', urlId: 'dup-url', preserveMe: 'winner' },
      },
      {
        id: otherUserRowId,
        user_id: userBId,
        updated_at: '2026-12-01T08:00:00.000Z',
        metadata: { localId: 'dup-local', urlId: 'dup-url', preserveMe: 'user-b' },
      },
    ];

    const { data, error } = await serviceClient.rpc('dedupe_project_metadata_sample', { p_rows: sampleRows });
    expect(error).toBeNull();

    const rows = data as Array<{ id: string; user_id: string; metadata: Record<string, unknown> }>;
    expect(rows).toHaveLength(4);

    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(tieWinnerId)?.metadata).toEqual({
      localId: 'dup-local',
      urlId: 'dup-url',
      preserveMe: 'winner',
    });
    expect(byId.get(tieLowerId)?.metadata).toEqual({ preserveMe: 'tie-loser' });
    expect(byId.get(olderId)?.metadata).toEqual({ preserveMe: 'older' });
    expect(byId.get(otherUserRowId)?.metadata).toEqual({
      localId: 'dup-local',
      urlId: 'dup-url',
      preserveMe: 'user-b',
    });

    const { data: strippedCount, error: helperErr } = await serviceClient.rpc('dedupe_project_metadata_keys');
    expect(helperErr).toBeNull();
    expect(strippedCount).toBe(0);
  });

  it('(b) unique index rejects a second row with the same (user_id, localId)', async () => {
    const sharedLocalId = `db_dup_local_${Date.now()}`;
    const sharedUrlId = `db_dup_url_${Date.now()}`;

    const firstA = await serviceClient
      .from('projects')
      .insert({
        user_id: userAId,
        title: 'User A Primary',
        metadata: { localId: sharedLocalId, urlId: sharedUrlId },
      })
      .select('id')
      .single();

    expect(firstA.error).toBeNull();

    const dupLocalA = await serviceClient.from('projects').insert({
      user_id: userAId,
      title: 'User A Duplicate localId',
      metadata: { localId: sharedLocalId, urlId: `${sharedUrlId}_other` },
    });
    expect(dupLocalA.error?.code).toBe('23505');

    const dupUrlA = await serviceClient.from('projects').insert({
      user_id: userAId,
      title: 'User A Duplicate urlId',
      metadata: { localId: `${sharedLocalId}_other`, urlId: sharedUrlId },
    });
    expect(dupUrlA.error?.code).toBe('23505');
  });

  it('(c) same localId is allowed for a different user', async () => {
    const crossUserLocalId = `db_cross_local_${Date.now()}`;
    const crossUserUrlId = `db_cross_url_${Date.now()}`;

    const firstA = await serviceClient
      .from('projects')
      .insert({
        user_id: userAId,
        title: 'User A Cross Keys',
        metadata: { localId: crossUserLocalId, urlId: crossUserUrlId },
      })
      .select('id')
      .single();

    expect(firstA.error).toBeNull();

    const firstB = await serviceClient
      .from('projects')
      .insert({
        user_id: userBId,
        title: 'User B Same Keys',
        metadata: { localId: crossUserLocalId, urlId: crossUserUrlId },
      })
      .select('id')
      .single();

    expect(firstB.error).toBeNull();
    expect(firstB.data?.id).toBeTruthy();
  });

  it('(d) RPC replaces messages and returns inserted count, including a message without created_at', async () => {
    const { conversationId } = await createProjectAndConversation(userAId, 'replace');

    const initialInsert = await serviceClient.rpc('replace_conversation_messages', {
      p_user_id: userAId,
      p_conversation_id: conversationId,
      p_messages: [{ role: 'user', parts: [{ type: 'text', text: 'Initial message' }] }],
    });

    expect(initialInsert.error).toBeNull();
    expect(initialInsert.data).toBe(1);

    // Second replacement mixes a message WITHOUT created_at (exercises SQL coalesce) and one WITH created_at
    const secondReplace = await serviceClient.rpc('replace_conversation_messages', {
      p_user_id: userAId,
      p_conversation_id: conversationId,
      p_messages: [
        { role: 'user', parts: [{ type: 'text', text: 'No timestamp msg' }] },
        {
          role: 'assistant',
          parts: [{ type: 'text', text: 'Explicit timestamp msg' }],
          created_at: '2026-12-11T10:01:00.000Z',
        },
      ],
    });

    expect(secondReplace.error).toBeNull();
    expect(secondReplace.data).toBe(2);

    const rows = await serviceClient
      .from('messages')
      .select('role, parts, created_at')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: true });

    expect(rows.error).toBeNull();
    expect(rows.data).toHaveLength(2);
    expect(rows.data?.every((row) => Boolean(row.created_at))).toBe(true);
    expect(rows.data?.map((row) => row.parts)).toEqual(
      expect.arrayContaining([
        [{ type: 'text', text: 'No timestamp msg' }],
        [{ type: 'text', text: 'Explicit timestamp msg' }],
      ]),
    );
  });

  it('(e) RPC rolls back on a bad payload and old messages survive', async () => {
    const { conversationId } = await createProjectAndConversation(userAId, 'rollback');

    const seed = await serviceClient.rpc('replace_conversation_messages', {
      p_user_id: userAId,
      p_conversation_id: conversationId,
      p_messages: [
        { role: 'user', parts: [{ type: 'text', text: 'Surviving prompt' }], created_at: '2026-12-11T10:00:00.000Z' },
        {
          role: 'assistant',
          parts: [{ type: 'text', text: 'Surviving reply' }],
          created_at: '2026-12-11T10:00:01.000Z',
        },
      ],
    });

    expect(seed.error).toBeNull();
    expect(seed.data).toBe(2);

    const badReplace = await serviceClient.rpc('replace_conversation_messages', {
      p_user_id: userAId,
      p_conversation_id: conversationId,
      p_messages: [
        { role: 'user', parts: [{ type: 'text', text: 'Temp valid row' }] },
        { role: 'invalid_role', parts: [{ type: 'text', text: 'Triggers check_violation' }] },
      ],
    });

    expect(badReplace.error).not.toBeNull();

    const afterRollback = await serviceClient
      .from('messages')
      .select('role, parts')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: true });

    expect(afterRollback.error).toBeNull();
    expect(afterRollback.data).toHaveLength(2);
    expect(afterRollback.data?.[0].parts).toEqual([{ type: 'text', text: 'Surviving prompt' }]);
    expect(afterRollback.data?.[1].parts).toEqual([{ type: 'text', text: 'Surviving reply' }]);
  });

  it('(f) RPC rejects the wrong user without modifying messages', async () => {
    const { conversationId } = await createProjectAndConversation(userAId, 'wrong_user');

    const seed = await serviceClient.rpc('replace_conversation_messages', {
      p_user_id: userAId,
      p_conversation_id: conversationId,
      p_messages: [{ role: 'user', parts: [{ type: 'text', text: 'Owned by A' }] }],
    });

    expect(seed.error).toBeNull();

    const wrongUser = await serviceClient.rpc('replace_conversation_messages', {
      p_user_id: userBId,
      p_conversation_id: conversationId,
      p_messages: [{ role: 'user', parts: [{ type: 'text', text: 'Hijacked by B' }] }],
    });

    expect(wrongUser.error).not.toBeNull();

    const afterWrongUser = await serviceClient
      .from('messages')
      .select('parts')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: true });

    expect(afterWrongUser.error).toBeNull();
    expect(afterWrongUser.data).toHaveLength(1);
    expect(afterWrongUser.data?.[0].parts).toEqual([{ type: 'text', text: 'Owned by A' }]);
  });

  it('(g) anon and authenticated roles cannot execute the RPCs', async () => {
    const { conversationId } = await createProjectAndConversation(userAId, 'perms');

    const anonCall = await anonClient.rpc('replace_conversation_messages', {
      p_user_id: userAId,
      p_conversation_id: conversationId,
      p_messages: [{ role: 'user', parts: [{ type: 'text', text: 'anon attempt' }] }],
    });
    expect(anonCall.error).not.toBeNull();

    const userCall = await userAClient.rpc('replace_conversation_messages', {
      p_user_id: userAId,
      p_conversation_id: conversationId,
      p_messages: [{ role: 'user', parts: [{ type: 'text', text: 'auth attempt' }] }],
    });
    expect(userCall.error).not.toBeNull();

    const anonDedupe = await anonClient.rpc('dedupe_project_metadata_keys');
    expect(anonDedupe.error).not.toBeNull();

    const userDedupe = await userAClient.rpc('dedupe_project_metadata_keys');
    expect(userDedupe.error).not.toBeNull();
  });
});
