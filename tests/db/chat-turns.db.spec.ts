import { execSync } from 'node:child_process';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createCreditReservationSession, createChatTurn, addChatTurnUsage } from '~/lib/.server/billing';
import { resetMissingCacheFieldWarningForTests } from '~/lib/.server/billing/pricing';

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
      await serviceClient.from('api_audit_logs').delete().eq('user_id', uid);
      await serviceClient.from('credit_reservations').delete().eq('user_id', uid);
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

  it('creditSession + finalizeOnStreamEnd persists cache_hit_tokens, cache_miss_tokens, and discounted cost to Postgres without missing-cache warning', async () => {
    resetMissingCacheFieldWarningForTests();

    const dbContext = {
      cloudflare: {
        env: {
          SUPABASE_URL: env.apiUrl,
          SUPABASE_ANON_KEY: env.anonKey,
          SUPABASE_SERVICE_ROLE_KEY: env.serviceRoleKey,
          ORIX_ENFORCE_CREDITS: 'true',
        },
      },
    };

    const { data: beforeAcc } = await serviceClient
      .from('credit_accounts')
      .select('balance')
      .eq('user_id', userAId)
      .single();

    const startBalance = Number(beforeAcc!.balance);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    try {
      const creditSession = await createCreditReservationSession({
        userId: userAId,
        endpoint: '/api/chat',
        provider: 'ORIX AI',
        model: 'autopilot-tier-2',
        tier: 2,
        fixedCreditCost: 2,
        routingSource: 'classifier',
        planTier: 'free',
        idempotencyKey: `db_audit_cache_${Date.now()}`,
        context: dbContext,
      });

      const turn = await createChatTurn({
        userId: userAId,
        tier: 2,
        creditsCharged: 2,
        context: dbContext,
      });
      expect(turn).not.toBeNull();
      creditSession.setTurnId(turn!.turnId);

      creditSession.addUsage({
        provider: 'deepseek',
        model: 'deepseek-flash',
        inputTokens: 6108,
        outputTokens: 250,
        totalTokens: 6358,
        cacheReadTokens: 3456,
        cacheMissTokens: 2652,
      });

      await addChatTurnUsage({
        turnId: turn!.turnId,
        userId: userAId,
        inputTokens: 6108,
        outputTokens: 250,
        cacheHitTokens: 3456,
        cacheMissTokens: 2652,
        context: dbContext,
      });

      const settlement = await creditSession.finalizeOnStreamEnd(false, 'stop');
      expect(settlement).toMatchObject({ amountSettled: 2 });

      const missingWarnings = logSpy.mock.calls
        .map((call) => call.map(String).join(' '))
        .filter((line) => line.includes('Cache token fields missing from provider response'));
      expect(missingWarnings).toEqual([]);

      const { data: persistedAudit, error: fetchAuditErr } = await serviceClient
        .from('api_audit_logs')
        .select(
          'turn_id, provider, model, prompt_tokens, completion_tokens, cache_hit_tokens, cache_miss_tokens, credits_charged, internal_error_details',
        )
        .eq('turn_id', turn!.turnId)
        .single();

      expect(fetchAuditErr).toBeNull();
      expect(persistedAudit).toMatchObject({
        turn_id: turn!.turnId,
        provider: 'deepseek',
        model: 'deepseek-flash',
        prompt_tokens: 6108,
        completion_tokens: 250,
        cache_hit_tokens: 3456,
        cache_miss_tokens: 2652,
        credits_charged: 2,
      });

      const details = JSON.parse(String(persistedAudit!.internal_error_details));
      expect(details.generationTokens).toMatchObject({
        cacheHitTokens: 3456,
        cacheMissTokens: 2652,
      });

      const { data: afterAcc } = await serviceClient
        .from('credit_accounts')
        .select('balance, reserved_balance')
        .eq('user_id', userAId)
        .single();

      expect(Number(afterAcc!.balance)).toBe(startBalance - 2);
      expect(Number(afterAcc!.reserved_balance)).toBe(0);
    } finally {
      resetMissingCacheFieldWarningForTests();
      logSpy.mockRestore();
    }
  });

  it('stuck reservations: sweep frees expired pending holds on next reserve, past-expiry unsettled reservations still settle, and settle-after-sweep / parallel race preserve invariants', async () => {
    const { data: accountRow, error: accErr } = await serviceClient
      .from('credit_accounts')
      .select('id, balance, reserved_balance, lifetime_granted, lifetime_spent')
      .eq('user_id', userAId)
      .single();
    expect(accErr).toBeNull();

    const accountId = String(accountRow!.id);
    const initialTotal = Number(accountRow!.lifetime_granted) - Number(accountRow!.lifetime_spent);

    // 1. Reserve 2 credits and simulate a crashed Worker by backdating expires_at past TTL + grace
    const { data: stuckRes, error: resErr } = await serviceClient.rpc('reserve_credits', {
      p_account_id: accountId,
      p_user_id: userAId,
      p_amount: 2,
      p_idempotency_key: `stuck_${Date.now()}_1`,
      p_provider: 'ORIX AI',
      p_model: 'autopilot-tier-2',
    });
    expect(resErr).toBeNull();

    const stuckResId = String((stuckRes as Record<string, unknown>).reservation_id);

    // Default TTL must be ~20 minutes (at least 18 minutes ahead)
    const expiresAtMs = Date.parse(String((stuckRes as Record<string, unknown>).expires_at));
    expect(expiresAtMs - Date.now()).toBeGreaterThan(18 * 60_000);

    const pastIso = new Date(Date.now() - 5 * 60_000).toISOString();

    const { error: backdateErr } = await serviceClient
      .from('credit_reservations')
      .update({ expires_at: pastIso })
      .eq('id', stuckResId);
    expect(backdateErr).toBeNull();

    // 2. Next reserve_credits atomically sweeps the stale pending reservation before reserving again
    const { data: nextRes, error: nextErr } = await serviceClient.rpc('reserve_credits', {
      p_account_id: accountId,
      p_user_id: userAId,
      p_amount: 2,
      p_idempotency_key: `fresh_${Date.now()}_2`,
      p_provider: 'ORIX AI',
      p_model: 'autopilot-tier-2',
    });
    expect(nextErr).toBeNull();

    const nextPayload = nextRes as Record<string, unknown>;
    expect(Number(nextPayload.reserved_balance)).toBe(2);
    expect(Number(nextPayload.available_balance) + Number(nextPayload.reserved_balance)).toBe(initialTotal);

    // 3. Settling the already-swept reservation is a safe no-op (no double charge, no negative balance)
    const { data: settleAfterSweep, error: afterSweepErr } = await serviceClient.rpc('settle_credit_reservation', {
      p_reservation_id: stuckResId,
      p_actual_usage: 2,
      p_user_id: userAId,
    });
    expect(afterSweepErr).toBeNull();
    expect((settleAfterSweep as Record<string, unknown>).status).toBe('already_expired');
    expect(Number((settleAfterSweep as Record<string, unknown>).amount_settled)).toBe(0);

    // Clean up fresh reservation so balance invariant starts cleanly for next subtest
    await serviceClient.rpc('cancel_credit_reservation', {
      p_reservation_id: String(nextPayload.reservation_id),
      p_user_id: userAId,
      p_reason: 'cleanup',
    });

    // 4. Settling a reservation that IS past expires_at (NOT yet swept) still succeeds
    const { data: slowRes } = await serviceClient.rpc('reserve_credits', {
      p_account_id: accountId,
      p_user_id: userAId,
      p_amount: 2,
      p_idempotency_key: `slow_${Date.now()}_3`,
      p_provider: 'ORIX AI',
      p_model: 'autopilot-tier-2',
    });

    const slowResId = String((slowRes as Record<string, unknown>).reservation_id);
    await serviceClient.from('credit_reservations').update({ expires_at: pastIso }).eq('id', slowResId);

    const { data: settledLate, error: lateErr } = await serviceClient.rpc('settle_credit_reservation', {
      p_reservation_id: slowResId,
      p_actual_usage: 2,
      p_user_id: userAId,
    });
    expect(lateErr).toBeNull();
    expect((settledLate as Record<string, unknown>).status).toBe('success');
    expect(Number((settledLate as Record<string, unknown>).amount_settled)).toBe(2);

    // 5. Parallel race between settle and sweep on an expired reservation never double-counts
    const { data: raceRes } = await serviceClient.rpc('reserve_credits', {
      p_account_id: accountId,
      p_user_id: userAId,
      p_amount: 5,
      p_idempotency_key: `race_${Date.now()}_4`,
      p_provider: 'ORIX AI',
      p_model: 'autopilot-tier-3',
    });

    const raceResId = String((raceRes as Record<string, unknown>).reservation_id);
    await serviceClient.from('credit_reservations').update({ expires_at: pastIso }).eq('id', raceResId);

    const [raceSettle, raceSweep] = await Promise.all([
      serviceClient.rpc('settle_credit_reservation', {
        p_reservation_id: raceResId,
        p_actual_usage: 5,
        p_user_id: userAId,
      }),
      serviceClient.rpc('sweep_expired_credit_reservations', {
        p_account_id: accountId,
        p_user_id: userAId,
      }),
    ]);

    expect(raceSettle.error).toBeNull();
    expect(raceSweep.error).toBeNull();

    const { data: finalAcc, error: finalErr } = await serviceClient
      .from('credit_accounts')
      .select('balance, reserved_balance, lifetime_granted, lifetime_spent')
      .eq('id', accountId)
      .single();
    expect(finalErr).toBeNull();
    expect(Number(finalAcc!.balance)).toBeGreaterThanOrEqual(0);
    expect(Number(finalAcc!.reserved_balance)).toBe(0);
    expect(Number(finalAcc!.balance) + Number(finalAcc!.reserved_balance) + Number(finalAcc!.lifetime_spent)).toBe(
      Number(finalAcc!.lifetime_granted),
    );
  });

  it('api_audit_logs accepts and stores refund_reason and client_conversation_id for realistic local chatId', async () => {
    const { data: row, error } = await serviceClient
      .from('api_audit_logs')
      .insert({
        user_id: userAId,
        conversation_id: null,
        client_conversation_id: '1',
        endpoint: '/api/chat',
        provider: 'ORIX AI',
        model: 'deepseek-flash',
        credits_charged: 0,
        status_code: 503,
        error_code: 'provider_unavailable',
        refund_reason: 'pre_stream_error',
      })
      .select('conversation_id, client_conversation_id, refund_reason, credits_charged')
      .single();

    expect(error).toBeNull();
    expect(row).toMatchObject({
      conversation_id: null,
      client_conversation_id: '1',
      refund_reason: 'pre_stream_error',
      credits_charged: 0,
    });

    const { data: userRows, error: userSelectErr } = await userAClient
      .from('api_audit_logs')
      .select('client_conversation_id')
      .eq('client_conversation_id', '1');

    expect(userSelectErr).toBeNull();
    expect(userRows!.length).toBeGreaterThanOrEqual(1);
  });

  it('reserve_credits, settle_credit_reservation, cancel_credit_reservation, and sweep enforce atomicity, isolation, and grace window', async () => {
    const { data: accAInit } = await serviceClient
      .from('credit_accounts')
      .select('id, balance, reserved_balance, lifetime_granted, lifetime_spent')
      .eq('user_id', userAId)
      .single();
    const { data: accBInit } = await serviceClient
      .from('credit_accounts')
      .select('id, balance, reserved_balance, lifetime_granted, lifetime_spent')
      .eq('user_id', userBId)
      .single();

    const accountAId = String(accAInit!.id);
    const accountBId = String(accBInit!.id);
    const startB = Number(accBInit!.balance);
    const startSpentB = Number(accBInit!.lifetime_spent);
    const grantedB = Number(accBInit!.lifetime_granted);

    // (a) Two parallel reserve_credits calls with balance for only one -> exactly one succeeds
    const halfPlus = Number((startB * 0.6).toFixed(4));
    const ts = Date.now();

    const [par1, par2] = await Promise.all([
      serviceClient.rpc('reserve_credits', {
        p_account_id: accountBId,
        p_user_id: userBId,
        p_amount: halfPlus,
        p_idempotency_key: `par_1_${ts}`,
        p_provider: 'ORIX AI',
        p_model: 'autopilot-tier-2',
      }),
      serviceClient.rpc('reserve_credits', {
        p_account_id: accountBId,
        p_user_id: userBId,
        p_amount: halfPlus,
        p_idempotency_key: `par_2_${ts}`,
        p_provider: 'ORIX AI',
        p_model: 'autopilot-tier-2',
      }),
    ]);

    const succeeded = [par1, par2].filter((r) => !r.error && r.data);
    const failed = [par1, par2].filter((r) => r.error);

    expect(succeeded).toHaveLength(1);
    expect(failed).toHaveLength(1);

    const winnerId = String((succeeded[0].data as Record<string, unknown>).reservation_id);

    await serviceClient.rpc('cancel_credit_reservation', {
      p_reservation_id: winnerId,
      p_user_id: userBId,
      p_reason: 'parallel_test_cleanup',
    });

    // (b) Reserve then settle charges exact fixed amount once and preserves balance + reserved_balance + spent === granted
    const { data: resB, error: errResB } = await serviceClient.rpc('reserve_credits', {
      p_account_id: accountBId,
      p_user_id: userBId,
      p_amount: 5,
      p_idempotency_key: `settle_fixed_${ts}`,
      p_provider: 'ORIX AI',
      p_model: 'autopilot-tier-3',
    });

    expect(errResB).toBeNull();

    const settleResId = String((resB as Record<string, unknown>).reservation_id);

    const { data: settleData, error: settleErr } = await serviceClient.rpc('settle_credit_reservation', {
      p_reservation_id: settleResId,
      p_actual_usage: 2,
      p_user_id: userBId,
    });

    expect(settleErr).toBeNull();
    expect(settleData).toMatchObject({ status: 'success', amount_settled: 2, amount_refunded: 3 });

    const { data: afterSettleB } = await serviceClient
      .from('credit_accounts')
      .select('balance, reserved_balance, lifetime_granted, lifetime_spent')
      .eq('id', accountBId)
      .single();

    expect(Number(afterSettleB!.balance)).toBe(startB - 2);
    expect(Number(afterSettleB!.reserved_balance)).toBe(0);
    expect(Number(afterSettleB!.lifetime_spent)).toBe(startSpentB + 2);
    expect(
      Number(afterSettleB!.balance) + Number(afterSettleB!.reserved_balance) + Number(afterSettleB!.lifetime_spent),
    ).toBe(grantedB);

    // (c) Reserve then cancel returns full amount without changing lifetime_spent
    const { data: cancelTarget, error: cancelTargetErr } = await serviceClient.rpc('reserve_credits', {
      p_account_id: accountBId,
      p_user_id: userBId,
      p_amount: 4,
      p_idempotency_key: `cancel_full_${ts}`,
      p_provider: 'ORIX AI',
      p_model: 'autopilot-tier-2',
    });

    expect(cancelTargetErr).toBeNull();

    const cancelResId = String((cancelTarget as Record<string, unknown>).reservation_id);

    const { data: cancelOut, error: cancelOutErr } = await serviceClient.rpc('cancel_credit_reservation', {
      p_reservation_id: cancelResId,
      p_user_id: userBId,
      p_reason: 'explicit_cancel_test',
    });

    expect(cancelOutErr).toBeNull();
    expect(cancelOut).toMatchObject({ status: 'success', amount_refunded: 4 });

    const { data: afterCancelB } = await serviceClient
      .from('credit_accounts')
      .select('balance, reserved_balance, lifetime_spent')
      .eq('id', accountBId)
      .single();

    expect(Number(afterCancelB!.balance)).toBe(startB - 2);
    expect(Number(afterCancelB!.reserved_balance)).toBe(0);
    expect(Number(afterCancelB!.lifetime_spent)).toBe(startSpentB + 2);

    // (d) Settle twice (idempotent already_settled) and cancel-after-settle never double-counts
    const { data: settleAgain, error: settleAgainErr } = await serviceClient.rpc('settle_credit_reservation', {
      p_reservation_id: settleResId,
      p_actual_usage: 2,
      p_user_id: userBId,
    });

    expect(settleAgainErr).toBeNull();
    expect((settleAgain as Record<string, unknown>).status).toBe('already_settled');

    const { error: cancelAfterSettleErr } = await serviceClient.rpc('cancel_credit_reservation', {
      p_reservation_id: settleResId,
      p_user_id: userBId,
      p_reason: 'illegal_cancel_after_settle',
    });

    expect(cancelAfterSettleErr).not.toBeNull();

    const { data: afterDoubleOpsB } = await serviceClient
      .from('credit_accounts')
      .select('balance, reserved_balance, lifetime_spent')
      .eq('id', accountBId)
      .single();

    expect(Number(afterDoubleOpsB!.balance)).toBe(startB - 2);
    expect(Number(afterDoubleOpsB!.reserved_balance)).toBe(0);
    expect(Number(afterDoubleOpsB!.lifetime_spent)).toBe(startSpentB + 2);

    // (e) Sweep never touches active holds, holds within 60s grace, or another account's expired holds
    const { data: activeResB } = await serviceClient.rpc('reserve_credits', {
      p_account_id: accountBId,
      p_user_id: userBId,
      p_amount: 1,
      p_idempotency_key: `active_b_${ts}`,
      p_provider: 'ORIX AI',
      p_model: 'autopilot-tier-1',
    });
    const { data: graceResB } = await serviceClient.rpc('reserve_credits', {
      p_account_id: accountBId,
      p_user_id: userBId,
      p_amount: 1,
      p_idempotency_key: `grace_b_${ts}`,
      p_provider: 'ORIX AI',
      p_model: 'autopilot-tier-1',
    });
    const { data: expiredResA } = await serviceClient.rpc('reserve_credits', {
      p_account_id: accountAId,
      p_user_id: userAId,
      p_amount: 1,
      p_idempotency_key: `expired_other_${ts}`,
      p_provider: 'ORIX AI',
      p_model: 'autopilot-tier-1',
    });

    const activeBId = String((activeResB as Record<string, unknown>).reservation_id);
    const graceBId = String((graceResB as Record<string, unknown>).reservation_id);
    const expiredAId = String((expiredResA as Record<string, unknown>).reservation_id);

    // Within 60s grace (expired only 10s ago)
    await serviceClient
      .from('credit_reservations')
      .update({ expires_at: new Date(Date.now() - 10_000).toISOString() })
      .eq('id', graceBId);

    // Past expires_at + 60s grace, but belongs to account A (other account)
    await serviceClient
      .from('credit_reservations')
      .update({ expires_at: new Date(Date.now() - 5 * 60_000).toISOString() })
      .eq('id', expiredAId);

    const { data: sweepB, error: sweepBErr } = await serviceClient.rpc('sweep_expired_credit_reservations', {
      p_account_id: accountBId,
      p_user_id: userBId,
    });

    expect(sweepBErr).toBeNull();
    expect(Number((sweepB as Record<string, unknown>).swept_count)).toBe(0);

    const { data: holdStatuses } = await serviceClient
      .from('credit_reservations')
      .select('id, status')
      .in('id', [activeBId, graceBId, expiredAId]);

    expect(holdStatuses).toHaveLength(3);
    expect(holdStatuses!.every((row) => row.status === 'pending')).toBe(true);

    // Clean up test reservations so both accounts end balanced
    await Promise.all([
      serviceClient.rpc('cancel_credit_reservation', {
        p_reservation_id: activeBId,
        p_user_id: userBId,
        p_reason: 'cleanup',
      }),
      serviceClient.rpc('cancel_credit_reservation', {
        p_reservation_id: graceBId,
        p_user_id: userBId,
        p_reason: 'cleanup',
      }),
      serviceClient.rpc('cancel_credit_reservation', {
        p_reservation_id: expiredAId,
        p_user_id: userAId,
        p_reason: 'cleanup',
      }),
    ]);
  });

  it('add_chat_turn_usage marks turns completed or failed and claim_chat_turn_continuation rejects subsequent claims', async () => {
    const { data: createdDone, error: createDoneErr } = await serviceClient.rpc('create_chat_turn', {
      p_user_id: userAId,
      p_tier: 2,
      p_credits_charged: 2,
      p_ttl_minutes: 30,
    });
    expect(createDoneErr).toBeNull();

    const completedTurnId = String((createdDone as Record<string, unknown>).turn_id);

    const { data: completedRow, error: completeErr } = await serviceClient.rpc('add_chat_turn_usage', {
      p_turn_id: completedTurnId,
      p_user_id: userAId,
      p_input_tokens: 300,
      p_output_tokens: 120,
      p_max_tokens: 500_000,
      p_terminal_status: 'completed',
    });
    expect(completeErr).toBeNull();
    expect(completedRow).toMatchObject({
      turn_id: completedTurnId,
      status: 'completed',
      total_input_tokens: 300,
      total_output_tokens: 120,
    });

    const { data: claimCompleted, error: claimCompletedErr } = await serviceClient.rpc('claim_chat_turn_continuation', {
      p_turn_id: completedTurnId,
      p_user_id: userAId,
      p_max_continuations: 40,
    });
    expect(claimCompletedErr).toBeNull();
    expect(claimCompleted).toBeNull();

    const { data: createdFail, error: createFailErr } = await serviceClient.rpc('create_chat_turn', {
      p_user_id: userAId,
      p_tier: 1,
      p_credits_charged: 1,
      p_ttl_minutes: 30,
    });
    expect(createFailErr).toBeNull();

    const failedTurnId = String((createdFail as Record<string, unknown>).turn_id);

    const { data: failedRow, error: failErr } = await serviceClient.rpc('add_chat_turn_usage', {
      p_turn_id: failedTurnId,
      p_user_id: userAId,
      p_input_tokens: 100,
      p_output_tokens: 20,
      p_max_tokens: 500_000,
      p_terminal_status: 'failed',
    });
    expect(failErr).toBeNull();
    expect(failedRow).toMatchObject({
      turn_id: failedTurnId,
      status: 'failed',
    });

    const { data: claimFailed, error: claimFailedErr } = await serviceClient.rpc('claim_chat_turn_continuation', {
      p_turn_id: failedTurnId,
      p_user_id: userAId,
      p_max_continuations: 40,
    });
    expect(claimFailedErr).toBeNull();
    expect(claimFailed).toBeNull();
  });
});
