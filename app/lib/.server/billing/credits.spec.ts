import type { User } from '@supabase/supabase-js';
import { createStaticHandler, RouterContextProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  calculateCreditsFromTokenUsage,
  createCreditReservationSession,
  estimateReservationCredits,
  getCreditSummaryForUser,
  shouldEnforceCredits,
} from './index';
import * as streamTextModule from '~/lib/.server/llm/stream-text';
import * as adminModule from '~/lib/.server/supabase/admin';
import { createSupabaseCookieAdapter } from '~/lib/.server/supabase/cookies';
import * as serverModule from '~/lib/.server/supabase/server';
import * as chatRoute from '~/routes/api.chat';
import * as creditsRoute from '~/routes/api.credits';
import * as enhancerRoute from '~/routes/api.enhancer';
import * as llmCallRoute from '~/routes/api.llmcall';

const mockUser: User = {
  id: 'usr_credit_1111-2222-3333-444455556666',
  app_metadata: {},
  user_metadata: { full_name: 'Credit Tester' },
  aud: 'authenticated',
  created_at: '2026-12-01T00:00:00.000Z',
  email: 'credits@orix.studio',
  email_confirmed_at: '2026-12-01T00:01:00.000Z',
};

function createTestContext(withServiceRole = true) {
  return Object.assign(new RouterContextProvider(), {
    clientAddress: '127.0.0.1',
    cloudflare: {
      env: {
        SUPABASE_URL: 'https://orixproj.supabase.co',
        SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.anon-test-key',
        ...(withServiceRole
          ? { SUPABASE_SERVICE_ROLE_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.service-role-test-key' }
          : {}),
      },
    },
  });
}

function createInMemoryBillingDb(initialBalance = 10.0) {
  let balance = initialBalance;
  let reservedBalance = 0;
  let lifetimeSpent = 0;

  const accountId = 'acc_00001111';

  const reservations = new Map<
    string,
    {
      id: string;
      accountId: string;
      userId: string;
      amountReserved: number;
      amountSettled: number;
      status: 'pending' | 'settled' | 'cancelled';
      idempotencyKey: string;
      provider: string;
      model: string;
    }
  >();

  const transactions: Array<Record<string, unknown>> = [];
  const auditLogs: Array<Record<string, unknown>> = [];

  const mockAdminClient = {
    from: (table: string) => {
      if (table === 'credit_accounts') {
        return {
          select: () => ({
            eq: (_col: string, val: string) => ({
              maybeSingle: async () =>
                val === mockUser.id
                  ? {
                      data: {
                        id: accountId,
                        user_id: mockUser.id,
                        balance,
                        reserved_balance: reservedBalance,
                        lifetime_granted: initialBalance,
                        lifetime_spent: lifetimeSpent,
                        last_refill_at: '2026-12-01T00:00:00.000Z',
                        updated_at: '2026-12-02T00:00:00.000Z',
                      },
                      error: null,
                    }
                  : { data: null, error: null },
            }),
          }),
        };
      }

      if (table === 'credit_transactions') {
        return {
          select: () => ({
            eq: () => ({
              order: () => ({
                limit: async () => ({ data: transactions, error: null }),
              }),
            }),
          }),
        };
      }

      if (table === 'api_audit_logs') {
        return {
          insert: async (row: Record<string, unknown>) => {
            auditLogs.push(row);
            return { data: null, error: null };
          },
          select: () => ({
            eq: () => ({
              order: () => ({
                limit: async () => ({ data: auditLogs, error: null }),
              }),
            }),
          }),
        };
      }

      throw new Error(`Unexpected table: ${table}`);
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn === 'reserve_credits') {
        const key = String(args.p_idempotency_key);
        const amount = Number(args.p_amount);
        const existing = [...reservations.values()].find((r) => r.idempotencyKey === key);

        if (existing) {
          if (
            existing.userId !== args.p_user_id ||
            existing.amountReserved !== amount ||
            existing.provider !== args.p_provider ||
            existing.model !== args.p_model
          ) {
            return {
              data: null,
              error: { message: `Idempotency conflict: key ${key} already exists with conflicting parameters.` },
            };
          }

          return {
            data: {
              status: 'already_reserved',
              reservation_id: existing.id,
              account_id: accountId,
              user_id: mockUser.id,
              amount_reserved: existing.amountReserved,
              available_balance: balance,
              reserved_balance: reservedBalance,
              expires_at: '2026-12-02T01:00:00.000Z',
            },
            error: null,
          };
        }

        if (balance < amount) {
          return {
            data: null,
            error: { message: `Insufficient credits: account has ${balance}, required ${amount}.` },
          };
        }

        balance = Number((balance - amount).toFixed(4));
        reservedBalance = Number((reservedBalance + amount).toFixed(4));

        const resId = `res_${reservations.size + 1}`;
        reservations.set(resId, {
          id: resId,
          accountId,
          userId: String(args.p_user_id),
          amountReserved: amount,
          amountSettled: 0,
          status: 'pending',
          idempotencyKey: key,
          provider: String(args.p_provider),
          model: String(args.p_model),
        });
        transactions.unshift({
          id: `tx_${transactions.length + 1}`,
          amount: -amount,
          balance_after: balance,
          transaction_type: 'usage',
          description: `Credit Reservation: ${args.p_provider}/${args.p_model}`,
          created_at: '2026-12-02T00:00:00.000Z',
        });

        return {
          data: {
            status: 'success',
            reservation_id: resId,
            account_id: accountId,
            user_id: mockUser.id,
            amount_reserved: amount,
            available_balance: balance,
            reserved_balance: reservedBalance,
            expires_at: '2026-12-02T01:00:00.000Z',
          },
          error: null,
        };
      }

      if (fn === 'settle_credit_reservation') {
        const res = reservations.get(String(args.p_reservation_id));

        if (!res) {
          return { data: null, error: { message: 'Reservation not found' } };
        }

        if (res.status === 'settled') {
          return {
            data: {
              status: 'already_settled',
              reservation_id: res.id,
              amount_reserved: res.amountReserved,
              amount_settled: res.amountSettled,
              amount_refunded: 0,
              available_balance: balance,
              reserved_balance: reservedBalance,
            },
            error: null,
          };
        }

        const actual = Number(args.p_actual_usage);

        if (actual > res.amountReserved) {
          return { data: null, error: { message: 'Actual usage exceeds reserved amount' } };
        }

        const unused = Number((res.amountReserved - actual).toFixed(4));
        balance = Number((balance + unused).toFixed(4));
        reservedBalance = Number(Math.max(0, reservedBalance - res.amountReserved).toFixed(4));
        lifetimeSpent = Number((lifetimeSpent + actual).toFixed(4));
        res.status = 'settled';
        res.amountSettled = actual;

        return {
          data: {
            status: 'success',
            reservation_id: res.id,
            amount_reserved: res.amountReserved,
            amount_settled: actual,
            amount_refunded: unused,
            available_balance: balance,
            reserved_balance: reservedBalance,
          },
          error: null,
        };
      }

      if (fn === 'cancel_credit_reservation') {
        const res = reservations.get(String(args.p_reservation_id));

        if (!res) {
          return { data: null, error: { message: 'Reservation not found' } };
        }

        if (res.status === 'cancelled') {
          return {
            data: {
              status: 'already_cancelled',
              reservation_id: res.id,
              amount_reserved: res.amountReserved,
              amount_refunded: 0,
              available_balance: balance,
              reserved_balance: reservedBalance,
            },
            error: null,
          };
        }

        balance = Number((balance + res.amountReserved).toFixed(4));
        reservedBalance = Number(Math.max(0, reservedBalance - res.amountReserved).toFixed(4));
        res.status = 'cancelled';

        return {
          data: {
            status: 'success',
            reservation_id: res.id,
            amount_reserved: res.amountReserved,
            amount_refunded: res.amountReserved,
            available_balance: balance,
            reserved_balance: reservedBalance,
          },
          error: null,
        };
      }

      throw new Error(`Unexpected RPC: ${fn}`);
    },
  };

  return {
    mockAdminClient,
    getState: () => ({ balance, reservedBalance, lifetimeSpent, reservations, auditLogs }),
  };
}

describe('ORIX Credit Engine & Metering (S1-09 / S1-10)', () => {
  beforeEach(() => {
    vi.spyOn(serverModule, 'createServerSupabaseClient').mockImplementation((request: Request) => {
      const cookieAdapter = createSupabaseCookieAdapter(request);
      return {
        supabase: {
          auth: {
            getUser: async () => ({ data: { user: mockUser }, error: null }),
          },
        } as never,
        headers: cookieAdapter.headers,
        cookieAdapter,
      };
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('computes token weights and reservation estimates safely', () => {
    expect(estimateReservationCredits('/api/chat', 0)).toBe(2.5);
    expect(estimateReservationCredits('/api/llmcall', 0)).toBe(1.0);

    expect(calculateCreditsFromTokenUsage({ inputTokens: 0, outputTokens: 0, totalTokens: 0 })).toBe(0);
    expect(calculateCreditsFromTokenUsage({ inputTokens: 1000, outputTokens: 1000, cacheReadTokens: 0 })).toBe(0.2);
    expect(calculateCreditsFromTokenUsage({ inputTokens: 1, outputTokens: 0 })).toBe(0.0001);
  });

  it('reserves, settles unused balance, prevents double charging, and records audit logs', async () => {
    const db = createInMemoryBillingDb(10.0);
    vi.spyOn(adminModule, 'createServiceRoleSupabaseClient').mockReturnValue(db.mockAdminClient as never);

    const context = createTestContext(true);

    const session = await createCreditReservationSession({
      userId: mockUser.id,
      endpoint: '/api/chat',
      idempotencyKey: 'idem-success-1',
      context,
    });

    expect(session.active).toBe(true);
    expect(db.getState().balance).toBe(7.5);
    expect(db.getState().reservedBalance).toBe(2.5);

    session.addUsage({ inputTokens: 1000, outputTokens: 1000, provider: 'deepseek', model: 'deepseek-flash' });

    const settled = await session.settle(200);
    expect(settled?.amountSettled).toBe(0.2);
    expect(settled?.amountRefunded).toBe(2.3);
    expect(db.getState().balance).toBe(9.8);
    expect(db.getState().reservedBalance).toBe(0);
    expect(db.getState().lifetimeSpent).toBe(0.2);
    expect(db.getState().auditLogs).toHaveLength(1);

    // Second settle or cancel call must be a safe no-op (no double charge or double refund)
    const secondSettle = await session.settle(200);
    await session.cancel('late cancel');
    expect(secondSettle).toBeNull();
    expect(db.getState().balance).toBe(9.8);
  });

  it('cancels 100% of reserved credits on failure or zero-token abort and settles partial tokens on mid-stream abort', async () => {
    const db = createInMemoryBillingDb(10.0);
    vi.spyOn(adminModule, 'createServiceRoleSupabaseClient').mockReturnValue(db.mockAdminClient as never);

    const context = createTestContext(true);

    const failedSession = await createCreditReservationSession({
      userId: mockUser.id,
      endpoint: '/api/llmcall',
      idempotencyKey: 'idem-fail-1',
      context,
    });
    expect(db.getState().balance).toBe(9.0);

    await failedSession.cancel('Upstream 503', 503, 'provider_unavailable', 'Timeout');
    expect(db.getState().balance).toBe(10.0);
    expect(db.getState().reservedBalance).toBe(0);
    expect(db.getState().auditLogs[0].credits_charged).toBe(0);

    const abortedSession = await createCreditReservationSession({
      userId: mockUser.id,
      endpoint: '/api/chat',
      idempotencyKey: 'idem-abort-partial',
      context,
    });
    abortedSession.addUsage({ inputTokens: 500, outputTokens: 200 });

    const partialSettlement = await abortedSession.finalizeOnStreamEnd(true);
    expect(partialSettlement?.amountSettled).toBe(0.055);
    expect(db.getState().balance).toBe(9.945);
  });

  it('handles idempotency replays, conflicts, and concurrent reservations without overspending', async () => {
    const db = createInMemoryBillingDb(5.0);
    vi.spyOn(adminModule, 'createServiceRoleSupabaseClient').mockReturnValue(db.mockAdminClient as never);

    const context = createTestContext(true);

    const first = await createCreditReservationSession({
      userId: mockUser.id,
      endpoint: '/api/chat',
      idempotencyKey: 'same-key',
      context,
    });
    const replay = await createCreditReservationSession({
      userId: mockUser.id,
      endpoint: '/api/chat',
      idempotencyKey: 'same-key',
      context,
    });
    expect(replay.reservation?.reservationId).toBe(first.reservation?.reservationId);
    expect(db.getState().balance).toBe(2.5);

    // Conflict when reusing same key with different endpoint/amount
    await expect(
      createCreditReservationSession({
        userId: mockUser.id,
        endpoint: '/api/llmcall',
        idempotencyKey: 'same-key',
        context,
      }),
    ).rejects.toMatchObject({ status: 409 });

    // Concurrent reservation test: balance is 2.5 left -> only 1 of 3 parallel /api/chat calls (2.5 each) can succeed
    const results = await Promise.allSettled([
      createCreditReservationSession({ userId: mockUser.id, endpoint: '/api/chat', idempotencyKey: 'conc-1', context }),
      createCreditReservationSession({ userId: mockUser.id, endpoint: '/api/chat', idempotencyKey: 'conc-2', context }),
      createCreditReservationSession({ userId: mockUser.id, endpoint: '/api/chat', idempotencyKey: 'conc-3', context }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(2);
    expect(rejected.every((r) => (r.reason as { status?: number }).status === 402)).toBe(true);
    expect(db.getState().balance).toBe(0);
  });

  it('enforces 402 on /api/chat and /api/enhancer (at 0 balance), returns 404 on managed /api/llmcall, and serves /api/credits truthfully', async () => {
    const db = createInMemoryBillingDb(0.1);

    const adminSpy = vi
      .spyOn(adminModule, 'createServiceRoleSupabaseClient')
      .mockReturnValue(db.mockAdminClient as never);

    const streamSpy = vi.spyOn(streamTextModule, 'streamText');

    const { queryRoute } = createStaticHandler([
      { path: '/api/credits', loader: creditsRoute.loader },
      { path: '/api/chat', action: chatRoute.action },
      { path: '/api/enhancer', action: enhancerRoute.action },
      { path: '/api/llmcall', action: llmCallRoute.action },
    ]);

    // 1. /api/credits returns real DB balance
    const creditsRes = (await queryRoute(new Request('https://orix.dev/api/credits'), {
      requestContext: createTestContext(true),
    })) as Response;
    expect(creditsRes.status).toBe(200);
    await expect(creditsRes.json()).resolves.toMatchObject({
      configured: true,
      account: { balance: 0.1 },
    });

    // 2. /api/chat blocks insufficient balance with 402 before calling streamText
    const chatRes = (await queryRoute(
      new Request('https://orix.dev/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          'Sec-Fetch-Site': 'same-origin',
        },
        body: JSON.stringify({
          messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Build app' }] }],
        }),
      }),
      { requestContext: createTestContext(true) },
    )) as Response;
    expect(chatRes.status).toBe(402);
    expect(streamSpy).not.toHaveBeenCalled();

    // 3. /api/enhancer blocks 0-balance with 402 (read-only), and managed /api/llmcall returns 404
    adminSpy.mockReturnValue(createInMemoryBillingDb(0).mockAdminClient as never);

    const enhancerRes = (await queryRoute(
      new Request('https://orix.dev/api/enhancer', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          'Sec-Fetch-Site': 'same-origin',
        },
        body: JSON.stringify({ message: 'Hello' }),
      }),
      { requestContext: createTestContext(true) },
    )) as Response;
    expect(enhancerRes.status).toBe(402);

    const llmRes = (await queryRoute(
      new Request('https://orix.dev/api/llmcall', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://orix.dev',
          'Sec-Fetch-Site': 'same-origin',
        },
        body: JSON.stringify({ message: 'Hello', streamOutput: false }),
      }),
      { requestContext: createTestContext(true) },
    )) as Response;
    expect(llmRes.status).toBe(404);

    // 4. Unconfigured DB returns configured: false without fabricating balances, while production fails closed
    const summaryNoDb = await getCreditSummaryForUser(mockUser.id, createTestContext(false));
    expect(summaryNoDb).toMatchObject({ configured: false, account: null, transactions: [], usageLogs: [] });

    vi.stubEnv('NODE_ENV', 'production');
    expect(shouldEnforceCredits(createTestContext(false))).toBe(true);
  });

  it('idempotently provisions missing profiles/credit_accounts via RPC and fallback without double-granting', async () => {
    const legacyUserId = 'usr_legacy_pre_migration_001';

    let provisionedRow: Record<string, unknown> | null = null;

    const upserts: Array<{ table: string; options?: Record<string, unknown> }> = [];
    const rpcCalls: string[] = [];

    const mockSupabase = {
      auth: {
        admin: {
          getUserById: vi.fn(async (id: string) => ({
            data:
              id === legacyUserId
                ? {
                    user: {
                      id: legacyUserId,
                      email: 'adilmisbah25@gmail.com',
                      user_metadata: { full_name: 'Adil' },
                    },
                  }
                : { user: null },
            error: null,
          })),
        },
      },
      from: (table: string) => ({
        select: () => ({
          eq: (_col: string, val: string) => ({
            maybeSingle: async () => {
              if (table === 'credit_accounts' && val === legacyUserId) {
                return { data: provisionedRow, error: null };
              }

              return { data: null, error: null };
            },
            order: () => ({
              limit: async () => ({ data: [], error: null }),
            }),
          }),
        }),
        upsert: async (row: Record<string, unknown>, options?: Record<string, unknown>) => {
          upserts.push({ table, options });

          if (table === 'credit_accounts' && !provisionedRow) {
            provisionedRow = {
              id: 'acc_legacy_001',
              user_id: legacyUserId,
              balance: row.balance,
              reserved_balance: 0,
              lifetime_granted: row.lifetime_granted,
              lifetime_spent: 0,
              last_refill_at: '2026-12-08T00:00:00.000Z',
              updated_at: '2026-12-08T00:00:00.000Z',
            };
          }

          return { error: null };
        },
      }),
      rpc: (async (fn: string, _params?: Record<string, unknown>): Promise<{ data: unknown; error: unknown }> => {
        rpcCalls.push(fn);

        if (fn === 'ensure_user_account_and_credits') {
          return {
            data: null,
            error: {
              code: 'PGRST202',
              message:
                'Could not find the function public.ensure_user_account_and_credits(p_user_id) in the schema cache',
            },
          };
        }

        return { data: null, error: { message: 'unexpected' } };
      }) as (fn: string, params?: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>,
    };

    vi.spyOn(adminModule, 'createServiceRoleSupabaseClient').mockReturnValue(mockSupabase as never);

    // Fallback provisions once when account is missing before migration push
    const firstSummary = await getCreditSummaryForUser(legacyUserId, createTestContext(true));
    expect(rpcCalls).toEqual(['ensure_user_account_and_credits']);
    expect(firstSummary.account).toMatchObject({ userId: legacyUserId, balance: 100, lifetimeGranted: 100 });
    expect(upserts.every((u) => u.options?.ignoreDuplicates === true)).toBe(true);

    const txUpsert = upserts.find((u) => u.table === 'credit_transactions');
    expect(txUpsert?.options?.onConflict).toBe('account_id,idempotency_key');

    // Second call finds existing account row directly without re-provisioning
    const secondSummary = await getCreditSummaryForUser(legacyUserId, createTestContext(true));
    expect(rpcCalls).toEqual(['ensure_user_account_and_credits']);
    expect(secondSummary.account?.balance).toBe(100);

    // Surfaces welcome bonus ledger error instead of silently skipping
    provisionedRow = null;

    const origFrom = mockSupabase.from;

    mockSupabase.from = ((table: string) => {
      const handler = origFrom(table);

      if (table === 'credit_transactions') {
        return {
          ...handler,
          upsert: async () => ({ error: { message: '42P10: there is no unique or exclusion constraint matching' } }),
        };
      }

      return handler;
    }) as typeof mockSupabase.from;

    await expect(getCreditSummaryForUser(legacyUserId, createTestContext(true))).rejects.toMatchObject({
      status: 503,
      code: 'billing_unavailable',
    });

    mockSupabase.from = origFrom;

    // When RPC IS deployed, reserveCreditsForRequest uses RPC directly when account row was initially absent
    provisionedRow = null;

    mockSupabase.rpc = async (fn: string, params: Record<string, unknown> = {}) => {
      rpcCalls.push(fn);

      if (fn === 'ensure_user_account_and_credits') {
        return {
          data: {
            id: 'acc_rpc_001',
            user_id: params.p_user_id,
            balance: 100,
            reserved_balance: 0,
            lifetime_granted: 100,
            lifetime_spent: 0,
          },
          error: null,
        };
      }

      if (fn === 'reserve_credits') {
        return {
          data: {
            reservation_id: 'res_rpc_001',
            account_id: params.p_account_id,
            user_id: params.p_user_id,
            amount_reserved: params.p_amount,
            available_balance: 97.5,
            reserved_balance: 2.5,
            expires_at: '2026-12-08T00:10:00.000Z',
          },
          error: null,
        };
      }

      return { data: null, error: { message: 'unknown' } };
    };

    const { reserveCreditsForRequest } = await import('./index');

    const reservation = await reserveCreditsForRequest({
      userId: legacyUserId,
      endpoint: '/api/chat',
      provider: 'ORIX AI',
      model: 'managed-auto',
      amount: 2.5,
      idempotencyKey: 'req-backfill-001',
      context: createTestContext(true),
    });

    expect(reservation.accountId).toBe('acc_rpc_001');
    expect(reservation.availableBalance).toBe(97.5);
  });
});
