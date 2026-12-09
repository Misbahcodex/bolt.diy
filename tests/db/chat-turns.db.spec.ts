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
    '[test:db] Skipping real-database tests: local Supabase stack is not running. Start Docker Desktop, then run `npx supabase start` and `npx supabase db reset`.',
  );
}

describe.skipIf(!localSupabase)('Real local Postgres & Supabase RPC integration tests (chat_turns + billing)', () => {
  const env = localSupabase!;

  let serviceClient: SupabaseClient;
  let anonClient: SupabaseClient;
  let userAClient: SupabaseClient;
  let userAId = '';
  let userBId = '';

  const createdUserIds: string[] = [];

  beforeAll(async () => {
    serviceClient = createClient(env.apiUrl, env.serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    anonClient = createClient(env.apiUrl, env.anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const emailA = `turn_db_a_${suffix}@orix.test`;
    const emailB = `turn_db_b_${suffix}@orix.test`;
    const password = 'TestPassword_!12345';

    const { data: createdA, error: errA } = await serviceClient.auth.admin.createUser({
      email: emailA,
      password,
      email_confirm: true,
      user_metadata: { full_name: 'DB Test User A' },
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
      user_metadata: { full_name: 'DB Test User B' },
    });

    if (errB || !createdB.user) {
      throw new Error(`Failed to create user B: ${errB?.message}`);
    }

    userBId = createdB.user.id;
    createdUserIds.push(userBId);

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
      await serviceClient.from('chat_turns').delete().eq('user_id', uid);
      await serviceClient.from('credit_transactions').delete().eq('idempotency_key', `welcome_bonus_${uid}`);
      await serviceClient.from('credit_accounts').delete().eq('user_id', uid);
      await serviceClient.from('profiles').delete().eq('id', uid);
      await serviceClient.auth.admin.deleteUser(uid);
    }
  });

  it('create_chat_turn works with service_role and is DENIED for anon and authenticated user keys', async () => {
    const { data, error } = await serviceClient.rpc('create_chat_turn', {
      p_user_id: userAId,
      p_tier: 2,
      p_credits_charged: 2,
      p_ttl_minutes: 30,
    });
    expect(error).toBeNull();
    expect(data).toMatchObject({
      user_id: userAId,
      tier: 2,
      credits_charged: 2,
      continuation_count: 0,
      status: 'active',
    });

    const anonRes = await anonClient.rpc('create_chat_turn', {
      p_user_id: userAId,
      p_tier: 2,
      p_credits_charged: 2,
      p_ttl_minutes: 30,
    });
    expect(anonRes.error).not.toBeNull();

    const userRes = await userAClient.rpc('create_chat_turn', {
      p_user_id: userAId,
      p_tier: 2,
      p_credits_charged: 2,
      p_ttl_minutes: 30,
    });
    expect(userRes.error).not.toBeNull();
  });

  it('claim succeeds and increments for the owning user, and returns null for another user or an expired turn', async () => {
    const { data: created, error: createErr } = await serviceClient.rpc('create_chat_turn', {
      p_user_id: userAId,
      p_tier: 1,
      p_credits_charged: 1,
      p_ttl_minutes: 30,
    });
    expect(createErr).toBeNull();

    const turnId = String((created as Record<string, unknown>).turn_id);

    // Claim by owning user succeeds
    const { data: claimed, error: claimErr } = await serviceClient.rpc('claim_chat_turn_continuation', {
      p_turn_id: turnId,
      p_user_id: userAId,
      p_max_continuations: 40,
    });
    expect(claimErr).toBeNull();
    expect(claimed).toMatchObject({ turn_id: turnId, tier: 1, continuation_count: 1 });

    // Claim by different user returns null
    const { data: wrongUserClaim, error: wrongUserErr } = await serviceClient.rpc('claim_chat_turn_continuation', {
      p_turn_id: turnId,
      p_user_id: userBId,
      p_max_continuations: 40,
    });
    expect(wrongUserErr).toBeNull();
    expect(wrongUserClaim).toBeNull();

    // Expired turn returns null
    const { data: expiredRow, error: expCreateErr } = await serviceClient.rpc('create_chat_turn', {
      p_user_id: userAId,
      p_tier: 2,
      p_credits_charged: 2,
      p_ttl_minutes: 30,
    });
    expect(expCreateErr).toBeNull();

    const expiredTurnId = String((expiredRow as Record<string, unknown>).turn_id);

    const { error: updateExpErr } = await serviceClient
      .from('chat_turns')
      .update({ expires_at: new Date(Date.now() - 120_000).toISOString() })
      .eq('turn_id', expiredTurnId);
    expect(updateExpErr).toBeNull();

    const { data: expiredClaim, error: expClaimErr } = await serviceClient.rpc('claim_chat_turn_continuation', {
      p_turn_id: expiredTurnId,
      p_user_id: userAId,
      p_max_continuations: 40,
    });
    expect(expClaimErr).toBeNull();
    expect(expiredClaim).toBeNull();
  });

  it('50 parallel claims on one turn with max 40 allow exactly 40 to succeed and leave continuation_count at 40', async () => {
    const { data: created, error: createErr } = await serviceClient.rpc('create_chat_turn', {
      p_user_id: userAId,
      p_tier: 2,
      p_credits_charged: 2,
      p_ttl_minutes: 30,
    });
    expect(createErr).toBeNull();

    const turnId = String((created as Record<string, unknown>).turn_id);

    const results = await Promise.all(
      Array.from({ length: 50 }, () =>
        serviceClient.rpc('claim_chat_turn_continuation', {
          p_turn_id: turnId,
          p_user_id: userAId,
          p_max_continuations: 40,
        }),
      ),
    );

    expect(results.every((r) => r.error === null)).toBe(true);

    const succeeded = results.filter((r) => r.data !== null);
    const rejected = results.filter((r) => r.data === null);
    expect(succeeded).toHaveLength(40);
    expect(rejected).toHaveLength(10);

    const { data: dbRow, error: readErr } = await serviceClient
      .from('chat_turns')
      .select('continuation_count')
      .eq('turn_id', turnId)
      .single();
    expect(readErr).toBeNull();
    expect(dbRow?.continuation_count).toBe(40);
  });

  it('add_chat_turn_usage crossing token limit marks status budget_exceeded and subsequent claims return null', async () => {
    const { data: created, error: createErr } = await serviceClient.rpc('create_chat_turn', {
      p_user_id: userAId,
      p_tier: 2,
      p_credits_charged: 2,
      p_ttl_minutes: 30,
    });
    expect(createErr).toBeNull();

    const turnId = String((created as Record<string, unknown>).turn_id);

    const { data: updated, error: usageErr } = await serviceClient.rpc('add_chat_turn_usage', {
      p_turn_id: turnId,
      p_user_id: userAId,
      p_input_tokens: 450_000,
      p_output_tokens: 60_000,
      p_max_tokens: 500_000,
      p_terminal_status: null,
    });
    expect(usageErr).toBeNull();
    expect(updated).toMatchObject({
      turn_id: turnId,
      total_input_tokens: 450_000,
      total_output_tokens: 60_000,
      status: 'budget_exceeded',
    });

    const { data: postClaim, error: postClaimErr } = await serviceClient.rpc('claim_chat_turn_continuation', {
      p_turn_id: turnId,
      p_user_id: userAId,
      p_max_continuations: 40,
    });
    expect(postClaimErr).toBeNull();
    expect(postClaim).toBeNull();
  });

  it('new user signup gets exactly ONE welcome bonus ledger row of 100 credits and re-running provisioning/backfill is idempotent', async () => {
    const { data: accountRow, error: accErr } = await serviceClient
      .from('credit_accounts')
      .select('id, balance, lifetime_granted')
      .eq('user_id', userAId)
      .single();
    expect(accErr).toBeNull();
    expect(Number(accountRow?.balance)).toBe(100);
    expect(Number(accountRow?.lifetime_granted)).toBe(100);

    const { data: txRowsBefore, error: txErr1 } = await serviceClient
      .from('credit_transactions')
      .select('id, amount, transaction_type, idempotency_key')
      .eq('account_id', accountRow!.id);
    expect(txErr1).toBeNull();
    expect(txRowsBefore).toHaveLength(1);
    expect(Number(txRowsBefore![0].amount)).toBe(100);
    expect(txRowsBefore![0].idempotency_key).toBe(`welcome_bonus_${userAId}`);

    // Re-running ensure_user_account_and_credits RPC and composite upsert does not throw 42P10 or add a second row
    const { error: ensureErr } = await serviceClient.rpc('ensure_user_account_and_credits', {
      p_user_id: userAId,
    });
    expect(ensureErr).toBeNull();

    const { error: upsertErr } = await serviceClient.from('credit_transactions').upsert(
      {
        account_id: accountRow!.id,
        amount: 100,
        balance_after: 100,
        transaction_type: 'bonus',
        idempotency_key: `welcome_bonus_${userAId}`,
        description: 'Initial Free Starting Credits',
      },
      { onConflict: 'account_id,idempotency_key', ignoreDuplicates: true },
    );
    expect(upsertErr).toBeNull();

    const { data: txRowsAfter, error: txErr2 } = await serviceClient
      .from('credit_transactions')
      .select('id')
      .eq('account_id', accountRow!.id);
    expect(txErr2).toBeNull();
    expect(txRowsAfter).toHaveLength(1);
  });

  it('RLS lets an authenticated user SELECT only their own chat_turns rows and blocks direct writes', async () => {
    const { data: rowB, error: errB } = await serviceClient.rpc('create_chat_turn', {
      p_user_id: userBId,
      p_tier: 2,
      p_credits_charged: 2,
      p_ttl_minutes: 30,
    });
    expect(errB).toBeNull();

    const userBTurnId = String((rowB as Record<string, unknown>).turn_id);

    const { data: visibleRows, error: selectErr } = await userAClient.from('chat_turns').select('turn_id, user_id');
    expect(selectErr).toBeNull();
    expect(visibleRows!.length).toBeGreaterThan(0);
    expect(visibleRows!.every((r) => r.user_id === userAId)).toBe(true);
    expect(visibleRows!.some((r) => r.turn_id === userBTurnId)).toBe(false);

    const directInsert = await userAClient.from('chat_turns').insert({
      user_id: userAId,
      tier: 1,
      credits_charged: 0,
    });
    expect(directInsert.error).not.toBeNull();
  });

  it('api_audit_logs and chat_turns store cache_hit_tokens, cache_miss_tokens, and completion_tokens accurately', async () => {
    const { data: created, error: createErr } = await serviceClient.rpc('create_chat_turn', {
      p_user_id: userAId,
      p_tier: 2,
      p_credits_charged: 2,
      p_ttl_minutes: 30,
    });
    expect(createErr).toBeNull();

    const turnId = String((created as Record<string, unknown>).turn_id);

    // Atomic cache-hit & cache-miss update in chat_turns
    const { data: updatedTurn, error: usageErr } = await serviceClient.rpc('add_chat_turn_usage', {
      p_turn_id: turnId,
      p_user_id: userAId,
      p_input_tokens: 10_000,
      p_output_tokens: 1_200,
      p_max_tokens: 500_000,
      p_terminal_status: null,
      p_cache_hit_tokens: 7_500,
      p_cache_miss_tokens: 2_500,
    });
    expect(usageErr).toBeNull();
    expect(updatedTurn).toMatchObject({
      turn_id: turnId,
      total_input_tokens: 10_000,
      total_output_tokens: 1_200,
      total_cache_hit_tokens: 7_500,
      total_cache_miss_tokens: 2_500,
    });

    // Audit row insertion stores cache_hit_tokens, cache_miss_tokens, and completion_tokens
    const { data: auditRow, error: auditInsertErr } = await serviceClient
      .from('api_audit_logs')
      .insert({
        user_id: userAId,
        turn_id: turnId,
        endpoint: '/api/chat',
        provider: 'deepseek',
        model: 'deepseek-flash',
        prompt_tokens: 10_000,
        completion_tokens: 1_200,
        total_tokens: 11_200,
        cache_hit_tokens: 7_500,
        cache_miss_tokens: 2_500,
        credits_charged: 2,
        status_code: 200,
      })
      .select('turn_id, prompt_tokens, completion_tokens, total_tokens, cache_hit_tokens, cache_miss_tokens')
      .single();

    expect(auditInsertErr).toBeNull();
    expect(auditRow).toMatchObject({
      turn_id: turnId,
      prompt_tokens: 10_000,
      completion_tokens: 1_200,
      total_tokens: 11_200,
      cache_hit_tokens: 7_500,
      cache_miss_tokens: 2_500,
    });
  });
});
