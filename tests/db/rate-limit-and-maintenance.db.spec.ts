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

describe.skipIf(!localSupabase)('Real Postgres tests: rate_limit_counters & sweep_all_maintenance', () => {
  const env = localSupabase!;

  let serviceClient: SupabaseClient;
  let anonClient: SupabaseClient;
  let userAClient: SupabaseClient;
  let userAId = '';
  let userAAccountId = '';

  const createdUserIds: string[] = [];

  beforeAll(async () => {
    serviceClient = createClient(env.apiUrl, env.serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    anonClient = createClient(env.apiUrl, env.anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const emailA = `rl_db_${suffix}@orix.test`;
    const password = 'TestPassword_!12345';

    const { data: createdA, error: errA } = await serviceClient.auth.admin.createUser({
      email: emailA,
      password,
      email_confirm: true,
    });

    if (errA || !createdA.user) {
      throw new Error(`Failed to create user: ${errA?.message}`);
    }

    userAId = createdA.user.id;
    createdUserIds.push(userAId);

    const { data: ensured } = await serviceClient.rpc('ensure_user_account_and_credits', { p_user_id: userAId });
    userAAccountId = String((ensured as { id: string }).id);

    userAClient = createClient(env.apiUrl, env.anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    await userAClient.auth.signInWithPassword({ email: emailA, password });
  });

  afterAll(async () => {
    if (!serviceClient) {
      return;
    }

    await serviceClient.from('rate_limit_counters').delete().like('key', 'test_rl_%');

    for (const uid of createdUserIds) {
      await serviceClient.from('chat_turns').delete().eq('user_id', uid);
      await serviceClient.from('credit_transactions').delete().eq('account_id', userAAccountId);
      await serviceClient.from('credit_reservations').delete().eq('account_id', userAAccountId);
      await serviceClient.from('credit_accounts').delete().eq('user_id', uid);
      await serviceClient.from('profiles').delete().eq('id', uid);
      await serviceClient.auth.admin.deleteUser(uid);
    }
  });

  it('consume_rate_limit is denied for anon/authenticated and allows exactly N of N+10 parallel calls', async () => {
    const key = `test_rl_parallel_${Date.now()}`;

    const anonRes = await anonClient.rpc('consume_rate_limit', { p_key: key, p_window_seconds: 60, p_limit: 5 });
    expect(anonRes.error).not.toBeNull();

    const userRes = await userAClient.rpc('consume_rate_limit', { p_key: key, p_window_seconds: 60, p_limit: 5 });
    expect(userRes.error).not.toBeNull();

    const limit = 5;

    const calls = await Promise.all(
      Array.from({ length: limit + 10 }, () =>
        serviceClient.rpc('consume_rate_limit', {
          p_key: key,
          p_window_seconds: 60,
          p_limit: limit,
        }),
      ),
    );

    expect(calls.every((c) => !c.error)).toBe(true);

    const allowedCount = calls.filter((c) => (c.data as Array<{ allowed: boolean }>)?.[0]?.allowed === true).length;
    const deniedCount = calls.filter((c) => (c.data as Array<{ allowed: boolean }>)?.[0]?.allowed === false).length;

    expect(allowedCount).toBe(limit);
    expect(deniedCount).toBe(10);
  });

  it('consume_rate_limit resets across window rollover and isolates keys per user and window', async () => {
    const user1MinKey = `test_rl_u1_${Date.now()}:min`;
    const user2MinKey = `test_rl_u2_${Date.now()}:min`;
    const user1HrKey = `test_rl_u1_${Date.now()}:hr`;

    const t0 = '2026-12-10T10:00:10.000Z';
    const t1 = '2026-12-10T10:01:10.000Z';

    for (let i = 0; i < 3; i++) {
      const r = await serviceClient.rpc('consume_rate_limit', {
        p_key: user1MinKey,
        p_window_seconds: 60,
        p_limit: 3,
        p_now: t0,
      });
      expect(r.data?.[0]?.allowed).toBe(true);
    }

    const denied = await serviceClient.rpc('consume_rate_limit', {
      p_key: user1MinKey,
      p_window_seconds: 60,
      p_limit: 3,
      p_now: t0,
    });
    expect(denied.data?.[0]?.allowed).toBe(false);

    // Different user is independent
    const otherUser = await serviceClient.rpc('consume_rate_limit', {
      p_key: user2MinKey,
      p_window_seconds: 60,
      p_limit: 3,
      p_now: t0,
    });
    expect(otherUser.data?.[0]?.allowed).toBe(true);

    // Next minute window resets min key while hour key continues tracking across t0 and t1
    const rolled = await serviceClient.rpc('consume_rate_limit', {
      p_key: user1MinKey,
      p_window_seconds: 60,
      p_limit: 3,
      p_now: t1,
    });
    expect(rolled.data?.[0]?.allowed).toBe(true);

    await serviceClient.rpc('consume_rate_limit', {
      p_key: user1HrKey,
      p_window_seconds: 3600,
      p_limit: 2,
      p_now: t0,
    });
    await serviceClient.rpc('consume_rate_limit', {
      p_key: user1HrKey,
      p_window_seconds: 3600,
      p_limit: 2,
      p_now: t1,
    });

    const hourExceeded = await serviceClient.rpc('consume_rate_limit', {
      p_key: user1HrKey,
      p_window_seconds: 3600,
      p_limit: 2,
      p_now: t1,
    });
    expect(hourExceeded.data?.[0]?.allowed).toBe(false);
  });

  it('sweep_all_maintenance expires stale reservations safely across parallel runs and prunes old rows', async () => {
    const staleKey = `test_sweep_stale_${Date.now()}`;
    const freshKey = `test_sweep_fresh_${Date.now()}`;

    const { data: staleRes } = await serviceClient.rpc('reserve_credits', {
      p_account_id: userAAccountId,
      p_user_id: userAId,
      p_amount: 5,
      p_idempotency_key: staleKey,
      p_provider: 'ORIX',
      p_model: 'deepseek-chat',
    });
    const { data: freshRes } = await serviceClient.rpc('reserve_credits', {
      p_account_id: userAAccountId,
      p_user_id: userAId,
      p_amount: 3,
      p_idempotency_key: freshKey,
      p_provider: 'ORIX',
      p_model: 'deepseek-chat',
    });

    const staleId = (staleRes as { reservation_id: string }).reservation_id;
    const freshId = (freshRes as { reservation_id: string }).reservation_id;

    // Backdate stale reservation past expires_at + 60s grace
    await serviceClient
      .from('credit_reservations')
      .update({ expires_at: new Date(Date.now() - 180_000).toISOString() })
      .eq('id', staleId);

    // Seed old rate_limit_counter (>2h) and old chat_turn (>30d)
    await serviceClient.from('rate_limit_counters').insert({
      key: `test_rl_old_${Date.now()}`,
      window_start: new Date(Date.now() - 3 * 3600 * 1000).toISOString(),
      window_seconds: 60,
      count: 1,
    });

    const { data: oldTurn } = await serviceClient.rpc('create_chat_turn', {
      p_user_id: userAId,
      p_tier: 1,
      p_credits_charged: 1,
      p_ttl_minutes: 30,
    });
    await serviceClient
      .from('chat_turns')
      .update({ created_at: new Date(Date.now() - 31 * 24 * 3600 * 1000).toISOString() })
      .eq('turn_id', (oldTurn as { turn_id: string }).turn_id);

    const { data: beforeAcc } = await serviceClient
      .from('credit_accounts')
      .select('balance, reserved_balance')
      .eq('id', userAAccountId)
      .single();

    const totalBefore = Number(beforeAcc!.balance) + Number(beforeAcc!.reserved_balance);

    // Run two parallel sweeps — must never double-count
    const [run1, run2] = await Promise.all([
      serviceClient.rpc('sweep_all_maintenance'),
      serviceClient.rpc('sweep_all_maintenance'),
    ]);

    expect(run1.error).toBeNull();
    expect(run2.error).toBeNull();

    const expiredSum =
      Number((run1.data as { reservations_expired: number }).reservations_expired) +
      Number((run2.data as { reservations_expired: number }).reservations_expired);
    expect(expiredSum).toBe(1);

    const { data: staleRow } = await serviceClient
      .from('credit_reservations')
      .select('status')
      .eq('id', staleId)
      .single();
    const { data: freshRow } = await serviceClient
      .from('credit_reservations')
      .select('status')
      .eq('id', freshId)
      .single();
    expect(staleRow!.status).toBe('expired');
    expect(freshRow!.status).toBe('pending');

    const { data: afterAcc } = await serviceClient
      .from('credit_accounts')
      .select('balance, reserved_balance')
      .eq('id', userAAccountId)
      .single();
    expect(Number(afterAcc!.balance) + Number(afterAcc!.reserved_balance)).toBe(totalBefore);
  });
});
