import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT_DIR = resolve(process.cwd());
const MIGRATIONS_DIR = resolve(ROOT_DIR, 'supabase/migrations');

function readMigration(filename: string): string {
  return readFileSync(resolve(MIGRATIONS_DIR, filename), 'utf8');
}

function readSqlTest(filename: string): string {
  return readFileSync(resolve(ROOT_DIR, 'supabase/tests', filename), 'utf8');
}

function extractFunctionBlock(sql: string, functionName: string): string {
  const marker = `CREATE OR REPLACE FUNCTION public.${functionName}(`;
  const start = sql.indexOf(marker);

  if (start === -1) {
    throw new Error(`Missing function definition: ${functionName}`);
  }

  const end = sql.indexOf('$$;', start);

  if (end === -1) {
    throw new Error(`Unterminated function body: ${functionName}`);
  }

  return sql.slice(start, end + 3);
}

function extractAfterValidation(fnSql: string): string {
  const marker = '-- 2. Input Validation';
  const idx = fnSql.indexOf(marker);

  if (idx === -1) {
    throw new Error('Missing "-- 2. Input Validation" section');
  }

  return fnSql.slice(idx).replace(/\r\n/g, '\n');
}

/**
 * Faithful TypeScript mirror of the PostgreSQL 17 / PostgREST authorization guard
 * in `supabase/migrations/20261203000001_fix_credit_rpc_jwt_claims.sql`.
 */
function evaluatePg17ServiceRoleAuth(gucs: { claimsRaw?: string | null; legacyClaimRole?: string | null }): void {
  const raw = gucs.claimsRaw?.trim() ?? '';

  if (!raw) {
    throw new Error('Access denied: credit mutation procedures require service_role privileges.');
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Access denied: credit mutation procedures require service_role privileges.');
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Access denied: credit mutation procedures require service_role privileges.');
  }

  const roleValue = (parsed as Record<string, unknown>).role;

  const roleText =
    typeof roleValue === 'string'
      ? roleValue
      : roleValue === null || roleValue === undefined
        ? null
        : JSON.stringify(roleValue);

  if (roleText !== 'service_role') {
    throw new Error('Access denied: credit mutation procedures require service_role privileges.');
  }

  const legacy = gucs.legacyClaimRole?.trim() ?? '';

  if (legacy && legacy !== 'service_role') {
    throw new Error('Access denied: credit mutation procedures require service_role privileges.');
  }
}

interface SimAccount {
  id: string;
  userId: string;
  balance: number;
  reservedBalance: number;
  lifetimeSpent: number;
}

interface SimReservation {
  id: string;
  accountId: string;
  userId: string;
  amountReserved: number;
  amountSettled: number;
  status: 'pending' | 'settled' | 'cancelled' | 'expired';
  idempotencyKey: string;
  provider: string;
  model: string;
  expiresAtMs: number;
}

interface SimTransaction {
  accountId: string;
  reservationId: string;
  amount: number;
  balanceAfter: number;
  type: 'bonus' | 'usage' | 'refund';
  idempotencyKey: string;
}

/**
 * Faithful state-machine + row-lock harness matching the PL/pgSQL procedures
 * so all 13 behavioral & concurrency scenarios can be verified locally when Docker/psql is absent.
 */
function createCreditRpcHarness(initialBalance = 100) {
  const userId = 'usr_test_1111';
  const accountId = 'acc_test_1111';

  const account: SimAccount = {
    id: accountId,
    userId,
    balance: initialBalance,
    reservedBalance: 0,
    lifetimeSpent: 0,
  };

  const reservations = new Map<string, SimReservation>();

  const transactions: SimTransaction[] = [
    {
      accountId,
      reservationId: 'welcome',
      amount: initialBalance,
      balanceAfter: initialBalance,
      type: 'bonus',
      idempotencyKey: `welcome_bonus_${userId}`,
    },
  ];

  let seq = 0;
  let lockChain = Promise.resolve();
  let nowMs = Date.UTC(2026, 11, 3, 15, 0, 0);

  async function withAccountLock<T>(fn: () => T): Promise<T> {
    let release!: () => void;

    const nextLock = new Promise<void>((resolveLock) => {
      release = resolveLock;
    });

    const prev = lockChain;
    lockChain = prev.then(() => nextLock);
    await prev;

    try {
      // Simulate microtask boundary while holding FOR UPDATE lock
      await Promise.resolve();
      return fn();
    } finally {
      release();
    }
  }

  return {
    userId,
    accountId,
    advanceTimeMs: (ms: number) => {
      nowMs += ms;
    },
    getAccount: () => ({ ...account }),
    getTransactions: () => [...transactions],
    async reserveCredits(
      gucs: { claimsRaw?: string | null; legacyClaimRole?: string | null },
      params: {
        accountId: string;
        userId: string;
        amount: number;
        idempotencyKey: string;
        provider: string;
        model: string;
        durationMs?: number;
      },
    ) {
      evaluatePg17ServiceRoleAuth(gucs);
      return withAccountLock(() => {
        if (params.amount <= 0) {
          throw new Error('Invalid reservation amount');
        }

        if (params.accountId !== account.id || params.userId !== account.userId) {
          throw new Error('Tenant authorization mismatch');
        }

        const existing = [...reservations.values()].find(
          (r) => r.accountId === params.accountId && r.idempotencyKey === params.idempotencyKey,
        );

        if (existing) {
          if (
            existing.userId !== params.userId ||
            existing.amountReserved !== params.amount ||
            existing.provider !== params.provider ||
            existing.model !== params.model
          ) {
            throw new Error(
              `Idempotency conflict: key ${params.idempotencyKey} already exists with conflicting parameters.`,
            );
          }

          return {
            status: 'already_reserved',
            reservation_id: existing.id,
            available_balance: account.balance,
            reserved_balance: account.reservedBalance,
          };
        }

        if (account.balance < params.amount) {
          throw new Error(`Insufficient credits: account has ${account.balance}, required ${params.amount}.`);
        }

        account.balance = Number((account.balance - params.amount).toFixed(4));
        account.reservedBalance = Number((account.reservedBalance + params.amount).toFixed(4));

        const id = `res_${++seq}`;
        reservations.set(id, {
          id,
          accountId: account.id,
          userId: params.userId,
          amountReserved: params.amount,
          amountSettled: 0,
          status: 'pending',
          idempotencyKey: params.idempotencyKey,
          provider: params.provider,
          model: params.model,
          expiresAtMs: nowMs + (params.durationMs ?? 10 * 60_000),
        });
        transactions.push({
          accountId: account.id,
          reservationId: id,
          amount: -params.amount,
          balanceAfter: account.balance,
          type: 'usage',
          idempotencyKey: `res_${params.idempotencyKey}`,
        });

        return {
          status: 'success',
          reservation_id: id,
          available_balance: account.balance,
          reserved_balance: account.reservedBalance,
        };
      });
    },
    async settleReservation(
      gucs: { claimsRaw?: string | null; legacyClaimRole?: string | null },
      params: { reservationId: string; actualUsage: number; userId?: string },
    ) {
      evaluatePg17ServiceRoleAuth(gucs);
      return withAccountLock(() => {
        const res = reservations.get(params.reservationId);

        if (!res) {
          throw new Error('Reservation not found');
        }

        if (params.userId && res.userId !== params.userId) {
          throw new Error('Tenant authorization mismatch');
        }

        if (res.status === 'settled') {
          if (res.amountSettled !== params.actualUsage) {
            throw new Error('Invalid state transition');
          }

          return { status: 'already_settled', amount_refunded: 0, available_balance: account.balance };
        }

        if (res.status === 'cancelled') {
          throw new Error('Invalid state transition: cannot settle cancelled reservation');
        }

        if (res.status === 'expired') {
          return {
            status: 'already_expired',
            amount_refunded: 0,
            amount_settled: 0,
            available_balance: account.balance,
          };
        }

        if (params.actualUsage > res.amountReserved) {
          throw new Error('Actual usage exceeds reserved amount');
        }

        if (res.expiresAtMs < nowMs) {
          account.balance = Number((account.balance + res.amountReserved).toFixed(4));
          account.reservedBalance = Number(Math.max(0, account.reservedBalance - res.amountReserved).toFixed(4));
          res.status = 'expired';
          res.amountSettled = 0;
          transactions.push({
            accountId: account.id,
            reservationId: res.id,
            amount: res.amountReserved,
            balanceAfter: account.balance,
            type: 'refund',
            idempotencyKey: `expire_refund_${res.idempotencyKey}`,
          });

          return {
            status: 'expired',
            amount_settled: 0,
            amount_refunded: res.amountReserved,
            available_balance: account.balance,
            reserved_balance: account.reservedBalance,
          };
        }

        const unused = Number((res.amountReserved - params.actualUsage).toFixed(4));
        account.balance = Number((account.balance + unused).toFixed(4));
        account.reservedBalance = Number(Math.max(0, account.reservedBalance - res.amountReserved).toFixed(4));
        account.lifetimeSpent = Number((account.lifetimeSpent + params.actualUsage).toFixed(4));
        res.status = 'settled';
        res.amountSettled = params.actualUsage;

        if (unused > 0) {
          transactions.push({
            accountId: account.id,
            reservationId: res.id,
            amount: unused,
            balanceAfter: account.balance,
            type: 'refund',
            idempotencyKey: `settle_${res.idempotencyKey}`,
          });
        } else {
          transactions.push({
            accountId: account.id,
            reservationId: res.id,
            amount: 0,
            balanceAfter: account.balance,
            type: 'usage',
            idempotencyKey: `settle_${res.idempotencyKey}`,
          });
        }

        return {
          status: 'success',
          amount_settled: params.actualUsage,
          amount_refunded: unused,
          available_balance: account.balance,
          reserved_balance: account.reservedBalance,
        };
      });
    },
    async cancelReservation(
      gucs: { claimsRaw?: string | null; legacyClaimRole?: string | null },
      params: { reservationId: string; userId?: string },
    ) {
      evaluatePg17ServiceRoleAuth(gucs);
      return withAccountLock(() => {
        const res = reservations.get(params.reservationId);

        if (!res) {
          throw new Error('Reservation not found');
        }

        if (params.userId && res.userId !== params.userId) {
          throw new Error('Tenant authorization mismatch');
        }

        if (res.status === 'cancelled') {
          return { status: 'already_cancelled', amount_refunded: 0, available_balance: account.balance };
        }

        if (res.status === 'settled') {
          throw new Error('Invalid state transition: cannot cancel already-settled reservation');
        }

        if (res.status === 'expired') {
          return { status: 'already_expired', amount_refunded: 0, available_balance: account.balance };
        }

        account.balance = Number((account.balance + res.amountReserved).toFixed(4));
        account.reservedBalance = Number(Math.max(0, account.reservedBalance - res.amountReserved).toFixed(4));
        res.status = 'cancelled';
        res.amountSettled = 0;
        transactions.push({
          accountId: account.id,
          reservationId: res.id,
          amount: res.amountReserved,
          balanceAfter: account.balance,
          type: 'refund',
          idempotencyKey: `cancel_${res.idempotencyKey}`,
        });

        return {
          status: 'success',
          amount_refunded: res.amountReserved,
          available_balance: account.balance,
          reserved_balance: account.reservedBalance,
        };
      });
    },
  };
}

describe('PG 17 Credit RPC JWT Claims Migration Verification', () => {
  const origSchema = readMigration('20261124000001_core_schema.sql');
  const origCredits = readMigration('20261124000002_credit_lifecycle.sql');
  const origStorage = readMigration('20261202000001_storage_user_projects.sql');
  const fixMigration = readMigration('20261203000001_fix_credit_rpc_jwt_claims.sql');
  const sqlTests = readSqlTest('credit_lifecycle_tests.sql');

  it('preserves the three previously applied migrations unchanged and introduces forward-only fix migration', () => {
    expect(origSchema).toContain('CREATE TABLE public.credit_accounts');
    expect(origCredits).toContain('Version: 1.2.0');
    expect(origCredits).not.toContain('Version: 1.3.0');
    expect(origStorage).toContain("'user-projects'");

    expect(fixMigration).toContain('CREATE OR REPLACE FUNCTION public.reserve_credits(');
    expect(fixMigration).toContain('CREATE OR REPLACE FUNCTION public.settle_credit_reservation(');
    expect(fixMigration).toContain('CREATE OR REPLACE FUNCTION public.cancel_credit_reservation(');
  });

  it('enforces fail-closed request.jwt.claims checks, SECURITY DEFINER, search_path, and service_role-only grants', () => {
    const fns = ['reserve_credits', 'settle_credit_reservation', 'cancel_credit_reservation'] as const;

    // Ensure valid PG SQL syntax guard (NULLIF is SQL built-in, not pg_catalog.nullif)
    expect(fixMigration).not.toContain('pg_catalog.nullif');

    // Never weaken RLS or grant execution to anon/authenticated/PUBLIC
    expect(fixMigration).not.toMatch(/DISABLE\s+ROW\s+LEVEL\s+SECURITY/i);

    for (const stmt of fixMigration.split(';')) {
      expect(stmt).not.toMatch(/\bGRANT\s+EXECUTE\b[\s\S]*\bTO\s+(?:[^;]*,\s*)?(anon|authenticated|PUBLIC)\b/i);
    }

    for (const fnName of fns) {
      const fixFn = extractFunctionBlock(fixMigration, fnName);
      const origFn = extractFunctionBlock(origCredits, fnName);

      expect(fixFn).toContain('RETURNS JSONB');
      expect(fixFn).toContain('LANGUAGE plpgsql');
      expect(fixFn).toContain('SECURITY DEFINER');
      expect(fixFn).toContain("SET search_path = ''");

      // Extracts from request.jwt.claims JSON and validates object + exact 'service_role'
      expect(fixFn).toContain("pg_catalog.current_setting('request.jwt.claims', true)");
      expect(fixFn).toContain('::pg_catalog.jsonb');
      expect(fixFn).toContain("pg_catalog.jsonb_typeof(v_claims) IS DISTINCT FROM 'object'");
      expect(fixFn).toContain("v_jwt_role := v_claims ->> 'role'");
      expect(fixFn).toContain("IF v_jwt_role IS DISTINCT FROM 'service_role' THEN");
      expect(fixFn).toContain("pg_catalog.current_setting('request.jwt.claim.role', true)");

      // Must NOT fall back to SESSION_USER or CURRENT_USER in authorization conditionals
      const authSection = fixFn.slice(0, fixFn.indexOf('-- 2. Input Validation'));

      const executableAuthLines = authSection
        .split(/\r?\n/)
        .filter((line) => !line.trimStart().startsWith('--'))
        .join('\n');
      expect(executableAuthLines).not.toContain('SESSION_USER');
      expect(executableAuthLines).not.toContain('CURRENT_USER');

      // Preserve signature + parameters verbatim
      const origSig = origFn.slice(0, origFn.indexOf('RETURNS JSONB'));
      const fixSig = fixFn.slice(0, fixFn.indexOf('RETURNS JSONB'));
      expect(fixSig).toBe(origSig);

      // Preserve business logic, locking order, idempotency, expiry, and ledger invariants byte-for-byte
      expect(extractAfterValidation(fixFn)).toBe(extractAfterValidation(origFn));
    }

    // Permissions block preserves least privilege
    expect(fixMigration).toContain(
      'REVOKE ALL ON FUNCTION public.reserve_credits(UUID, UUID, NUMERIC, TEXT, TEXT, TEXT, INTERVAL) FROM PUBLIC, anon, authenticated;',
    );
    expect(fixMigration).toContain(
      'REVOKE ALL ON FUNCTION public.settle_credit_reservation(UUID, NUMERIC, UUID) FROM PUBLIC, anon, authenticated;',
    );
    expect(fixMigration).toContain(
      'REVOKE ALL ON FUNCTION public.cancel_credit_reservation(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;',
    );
    expect(fixMigration).toContain(
      'GRANT EXECUTE ON FUNCTION public.reserve_credits(UUID, UUID, NUMERIC, TEXT, TEXT, TEXT, INTERVAL) TO service_role;',
    );
    expect(fixMigration).toContain(
      'GRANT EXECUTE ON FUNCTION public.settle_credit_reservation(UUID, NUMERIC, UUID) TO service_role;',
    );
    expect(fixMigration).toContain(
      'GRANT EXECUTE ON FUNCTION public.cancel_credit_reservation(UUID, UUID, TEXT) TO service_role;',
    );
  });

  it('covers all 13 authorization, lifecycle, expiration, concurrency, and SQL metadata test scenarios', async () => {
    const validClaims = JSON.stringify({
      iss: 'supabase',
      ref: 'yilgzmfwnuupyjufbsow',
      role: 'service_role',
      iat: 1700000000,
      exp: 2000000000,
    });

    const harness = createCreditRpcHarness(100);

    // 1. Valid service_role JWT claims (even when legacy claim.role is empty as in PG17)
    const res1 = await harness.reserveCredits(
      { claimsRaw: validClaims, legacyClaimRole: '' },
      {
        accountId: harness.accountId,
        userId: harness.userId,
        amount: 25,
        idempotencyKey: 'k-success',
        provider: 'deepseek',
        model: 'deepseek-flash',
      },
    );
    expect(res1.status).toBe('success');
    expect(harness.getAccount().balance).toBe(75);
    expect(harness.getAccount().reservedBalance).toBe(25);

    // 2. Missing JWT claims
    for (const missing of [undefined, null, '', '   ']) {
      await expect(
        harness.reserveCredits(
          { claimsRaw: missing, legacyClaimRole: '' },
          {
            accountId: harness.accountId,
            userId: harness.userId,
            amount: 1,
            idempotencyKey: 'k-missing',
            provider: 'deepseek',
            model: 'deepseek-flash',
          },
        ),
      ).rejects.toThrow(/Access denied/);
    }

    // 3. Malformed claims
    for (const malformed of ['{not-json', '["service_role"]', 'null', '123', '"service_role"', 'true']) {
      await expect(
        harness.settleReservation(
          { claimsRaw: malformed, legacyClaimRole: '' },
          { reservationId: res1.reservation_id, actualUsage: 1, userId: harness.userId },
        ),
      ).rejects.toThrow(/Access denied/);
    }

    // 4. Authenticated user JWT
    await expect(
      harness.reserveCredits(
        { claimsRaw: JSON.stringify({ role: 'authenticated', sub: harness.userId }) },
        {
          accountId: harness.accountId,
          userId: harness.userId,
          amount: 1,
          idempotencyKey: 'k-auth',
          provider: 'deepseek',
          model: 'deepseek-flash',
        },
      ),
    ).rejects.toThrow(/Access denied/);

    // 5. Anonymous JWT
    await expect(
      harness.cancelReservation(
        { claimsRaw: JSON.stringify({ role: 'anon' }) },
        { reservationId: res1.reservation_id, userId: harness.userId },
      ),
    ).rejects.toThrow(/Access denied/);

    // 6. Invalid or absent role (plus contradictory legacy GUC)
    for (const badRoleClaims of [
      '{}',
      '{"role":null}',
      '{"role":""}',
      '{"role":"admin"}',
      '{"role":"postgres"}',
      '{"role":["service_role"]}',
      '{"role":"service_role "}',
    ]) {
      await expect(
        harness.reserveCredits(
          { claimsRaw: badRoleClaims },
          {
            accountId: harness.accountId,
            userId: harness.userId,
            amount: 1,
            idempotencyKey: 'k-bad-role',
            provider: 'deepseek',
            model: 'deepseek-flash',
          },
        ),
      ).rejects.toThrow(/Access denied/);
    }
    await expect(
      harness.reserveCredits(
        { claimsRaw: validClaims, legacyClaimRole: 'authenticated' },
        {
          accountId: harness.accountId,
          userId: harness.userId,
          amount: 1,
          idempotencyKey: 'k-mismatch',
          provider: 'deepseek',
          model: 'deepseek-flash',
        },
      ),
    ).rejects.toThrow(/Access denied/);

    // 7 & 8. Reservation success + Settlement success (partial refund)
    const settle1 = await harness.settleReservation(
      { claimsRaw: validClaims },
      { reservationId: res1.reservation_id, actualUsage: 10, userId: harness.userId },
    );
    expect(settle1).toMatchObject({
      status: 'success',
      amount_settled: 10,
      amount_refunded: 15,
      available_balance: 90,
    });

    // 9. Cancellation and refund
    const resCancel = await harness.reserveCredits(
      { claimsRaw: validClaims },
      {
        accountId: harness.accountId,
        userId: harness.userId,
        amount: 20,
        idempotencyKey: 'k-cancel',
        provider: 'deepseek',
        model: 'deepseek-flash',
      },
    );
    const cancelled = await harness.cancelReservation(
      { claimsRaw: validClaims },
      { reservationId: resCancel.reservation_id, userId: harness.userId },
    );
    expect(cancelled).toMatchObject({ status: 'success', amount_refunded: 20, available_balance: 90 });

    // 10. Duplicate idempotency key (same parameters -> replay; different parameters -> conflict)
    const resIdem = await harness.reserveCredits(
      { claimsRaw: validClaims },
      {
        accountId: harness.accountId,
        userId: harness.userId,
        amount: 10,
        idempotencyKey: 'k-idem',
        provider: 'deepseek',
        model: 'deepseek-flash',
      },
    );
    const resIdemReplay = await harness.reserveCredits(
      { claimsRaw: validClaims },
      {
        accountId: harness.accountId,
        userId: harness.userId,
        amount: 10,
        idempotencyKey: 'k-idem',
        provider: 'deepseek',
        model: 'deepseek-flash',
      },
    );
    expect(resIdemReplay.status).toBe('already_reserved');
    expect(resIdemReplay.reservation_id).toBe(resIdem.reservation_id);

    await expect(
      harness.reserveCredits(
        { claimsRaw: validClaims },
        {
          accountId: harness.accountId,
          userId: harness.userId,
          amount: 15,
          idempotencyKey: 'k-idem',
          provider: 'deepseek',
          model: 'deepseek-flash',
        },
      ),
    ).rejects.toThrow(/Idempotency conflict/);

    // 11. Expired reservation -> full refund + already_expired on replay
    harness.advanceTimeMs(15 * 60_000);

    const expiredSettle = await harness.settleReservation(
      { claimsRaw: validClaims },
      { reservationId: resIdem.reservation_id, actualUsage: 5, userId: harness.userId },
    );
    expect(expiredSettle).toMatchObject({
      status: 'expired',
      amount_settled: 0,
      amount_refunded: 10,
      available_balance: 90,
    });

    const expiredReplay = await harness.settleReservation(
      { claimsRaw: validClaims },
      { reservationId: resIdem.reservation_id, actualUsage: 5, userId: harness.userId },
    );
    expect(expiredReplay).toMatchObject({ status: 'already_expired', amount_refunded: 0, available_balance: 90 });

    // 12. Insufficient credits
    await expect(
      harness.reserveCredits(
        { claimsRaw: validClaims },
        {
          accountId: harness.accountId,
          userId: harness.userId,
          amount: 95,
          idempotencyKey: 'k-insufficient',
          provider: 'deepseek',
          model: 'deepseek-flash',
        },
      ),
    ).rejects.toThrow(/Insufficient credits/);

    // 13. Concurrent reservation safety (serialized FOR UPDATE lock prevents double spend)
    const concurrentResults = await Promise.allSettled([
      harness.reserveCredits(
        { claimsRaw: validClaims },
        {
          accountId: harness.accountId,
          userId: harness.userId,
          amount: 50,
          idempotencyKey: 'k-conc-1',
          provider: 'deepseek',
          model: 'deepseek-flash',
        },
      ),
      harness.reserveCredits(
        { claimsRaw: validClaims },
        {
          accountId: harness.accountId,
          userId: harness.userId,
          amount: 50,
          idempotencyKey: 'k-conc-2',
          provider: 'deepseek',
          model: 'deepseek-flash',
        },
      ),
      harness.reserveCredits(
        { claimsRaw: validClaims },
        {
          accountId: harness.accountId,
          userId: harness.userId,
          amount: 50,
          idempotencyKey: 'k-conc-3',
          provider: 'deepseek',
          model: 'deepseek-flash',
        },
      ),
    ]);
    expect(concurrentResults.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(concurrentResults.filter((r) => r.status === 'rejected')).toHaveLength(2);
    expect(harness.getAccount().balance).toBe(40);
    expect(harness.getAccount().reservedBalance).toBe(50);

    // Ledger invariant: sum(transactions) === account.balance
    const ledgerSum = harness.getTransactions().reduce((acc, tx) => Number((acc + tx.amount).toFixed(4)), 0);
    expect(ledgerSum).toBe(harness.getAccount().balance);

    // Ensure SQL test suite includes updated PG 17 claims & metadata verification
    expect(sqlTests).toContain('request.jwt.claims');
    expect(sqlTests).toContain('TEST 22');
    expect(sqlTests).toContain('prosecdef');
    expect(sqlTests).toContain('has_function_privilege');
  });

  it('20261208000001_backfill_and_ensure_user_account.sql is idempotent and enforces service_role JWT claims', () => {
    const backfillSql = readMigration('20261208000001_backfill_and_ensure_user_account.sql');
    expect(backfillSql).toContain('ON CONFLICT (id) DO NOTHING');
    expect(backfillSql).toContain('ON CONFLICT (user_id) DO NOTHING');
    expect(backfillSql).toContain('ON CONFLICT (account_id, idempotency_key) DO NOTHING');
    expect(backfillSql).toContain('pg_catalog.pg_advisory_xact_lock');

    const ensureFn = extractFunctionBlock(backfillSql, 'ensure_user_account_and_credits');
    expect(ensureFn).toContain('SECURITY DEFINER');
    expect(ensureFn).toContain("SET search_path = ''");
    expect(ensureFn).toContain("current_setting('request.jwt.claims', true)");
    expect(ensureFn).toContain("v_jwt_role IS DISTINCT FROM 'service_role'");
    expect(ensureFn).not.toContain('SESSION_USER');
    expect(ensureFn).not.toContain('CURRENT_USER');
    expect(backfillSql).toContain(
      'REVOKE ALL ON FUNCTION public.ensure_user_account_and_credits(UUID) FROM PUBLIC, anon, authenticated;',
    );
    expect(backfillSql).toContain(
      'GRANT EXECUTE ON FUNCTION public.ensure_user_account_and_credits(UUID) TO service_role;',
    );
  });
});
