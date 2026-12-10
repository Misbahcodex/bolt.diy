-- ============================================================================
-- MIGRATION: 20261209000002_billing_settlement_and_stuck_reservations
-- Purpose:
--   1. Record `refund_reason` in `api_audit_logs` on turn/request cancellation.
--   2. Update default reservation TTL from 10 minutes to 20 minutes
--      (MAX_RESPONSE_SEGMENTS [3] * attemptMs [5m] = 15m + 5m margin).
--   3. Add atomic per-account stale pending reservation sweep (with 60s grace)
--      invoked under `credit_accounts FOR UPDATE` in `reserve_credits` and
--      exposed via `sweep_expired_credit_reservations` for minimum-balance checks.
--   4. Allow `settle_credit_reservation` to settle unswept reservations past
--      `expires_at` (since the user received the service), while keeping
--      settlement of already-swept (`expired`) reservations a safe no-op.
-- ============================================================================

-- 1. Track explicit refund reasons on audit logs
ALTER TABLE public.api_audit_logs
  ADD COLUMN IF NOT EXISTS refund_reason TEXT;

GRANT SELECT (refund_reason) ON public.api_audit_logs TO authenticated;

-- 2. Private locked helper: must only be invoked while caller holds FOR UPDATE on `credit_accounts`
CREATE OR REPLACE FUNCTION public._sweep_expired_credit_reservations_locked(
  p_account_id UUID,
  p_grace_interval INTERVAL DEFAULT INTERVAL '60 seconds'
)
RETURNS TABLE (
  swept_count INTEGER,
  amount_refunded NUMERIC(14, 4),
  new_balance NUMERIC(14, 4),
  new_reserved NUMERIC(14, 4)
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_account RECORD;
  v_res RECORD;
  v_running_balance NUMERIC(14, 4);
  v_running_reserved NUMERIC(14, 4);
  v_total_refunded NUMERIC(14, 4) := 0.0000;
  v_count INTEGER := 0;
BEGIN
  SELECT id, balance, reserved_balance
  INTO v_account
  FROM public.credit_accounts
  WHERE id = p_account_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Credit account not found: %', p_account_id;
  END IF;

  v_running_balance := v_account.balance;
  v_running_reserved := v_account.reserved_balance;

  -- Lock candidate pending reservations past expires_at + grace in deterministic order
  FOR v_res IN
    SELECT id, amount_reserved, idempotency_key
    FROM public.credit_reservations
    WHERE account_id = p_account_id
      AND status = 'pending'
      AND (expires_at + COALESCE(p_grace_interval, INTERVAL '60 seconds')) <= pg_catalog.now()
    ORDER BY created_at ASC, id ASC
    FOR UPDATE
  LOOP
    v_count := v_count + 1;
    v_total_refunded := v_total_refunded + v_res.amount_reserved;
    v_running_balance := v_running_balance + v_res.amount_reserved;
    v_running_reserved := GREATEST(0.0000, v_running_reserved - v_res.amount_reserved);

    UPDATE public.credit_reservations
    SET status = 'expired',
        amount_settled = 0.0000,
        updated_at = pg_catalog.now()
    WHERE id = v_res.id;

    INSERT INTO public.credit_transactions (
      account_id,
      reservation_id,
      amount,
      balance_after,
      transaction_type,
      idempotency_key,
      description,
      created_at
    )
    VALUES (
      p_account_id,
      v_res.id,
      v_res.amount_reserved,
      v_running_balance,
      'refund',
      'expire_refund_' || v_res.idempotency_key,
      'Expired Reservation Refund: ' || v_res.amount_reserved || ' credits returned',
      pg_catalog.now()
    )
    ON CONFLICT (account_id, idempotency_key) DO NOTHING;
  END LOOP;

  IF v_count > 0 THEN
    UPDATE public.credit_accounts
    SET balance = v_running_balance,
        reserved_balance = v_running_reserved,
        updated_at = pg_catalog.now()
    WHERE id = p_account_id;
  END IF;

  swept_count := v_count;
  amount_refunded := v_total_refunded;
  new_balance := v_running_balance;
  new_reserved := v_running_reserved;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public._sweep_expired_credit_reservations_locked(UUID, INTERVAL)
  FROM PUBLIC, anon, authenticated, service_role;

-- 3. Service-role RPC for minimum-balance checks and on-demand account cleanup
CREATE OR REPLACE FUNCTION public.sweep_expired_credit_reservations(
  p_account_id UUID,
  p_user_id UUID DEFAULT NULL,
  p_grace_interval INTERVAL DEFAULT INTERVAL '60 seconds'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_claims_raw TEXT;
  v_claims pg_catalog.jsonb;
  v_jwt_role TEXT;
  v_legacy_role TEXT;
  v_account RECORD;
  v_swept RECORD;
BEGIN
  v_claims_raw := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('request.jwt.claims', true)), '');
  IF v_claims_raw IS NULL THEN
    RAISE EXCEPTION 'Access denied: credit mutation procedures require service_role privileges.';
  END IF;

  BEGIN
    v_claims := v_claims_raw::pg_catalog.jsonb;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Access denied: credit mutation procedures require service_role privileges.';
  END;

  IF pg_catalog.jsonb_typeof(v_claims) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Access denied: credit mutation procedures require service_role privileges.';
  END IF;

  v_jwt_role := v_claims ->> 'role';
  IF v_jwt_role IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Access denied: credit mutation procedures require service_role privileges.';
  END IF;

  v_legacy_role := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('request.jwt.claim.role', true)), '');
  IF v_legacy_role IS NOT NULL AND v_legacy_role IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Access denied: credit mutation procedures require service_role privileges.';
  END IF;

  IF p_account_id IS NULL THEN
    RAISE EXCEPTION 'Invalid parameter: account_id must not be null.';
  END IF;

  SELECT id, user_id
  INTO v_account
  FROM public.credit_accounts
  WHERE id = p_account_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Credit account not found: %', p_account_id;
  END IF;

  IF p_user_id IS NOT NULL AND v_account.user_id != p_user_id THEN
    RAISE EXCEPTION 'Tenant authorization mismatch: account % does not belong to user %.', p_account_id, p_user_id;
  END IF;

  SELECT swept_count, amount_refunded, new_balance, new_reserved
  INTO v_swept
  FROM public._sweep_expired_credit_reservations_locked(p_account_id, p_grace_interval);

  RETURN pg_catalog.jsonb_build_object(
    'status', 'ok',
    'account_id', p_account_id,
    'user_id', v_account.user_id,
    'swept_count', COALESCE(v_swept.swept_count, 0),
    'amount_refunded', COALESCE(v_swept.amount_refunded, 0.0000),
    'available_balance', v_swept.new_balance,
    'reserved_balance', v_swept.new_reserved
  );
END;
$$;

REVOKE ALL ON FUNCTION public.sweep_expired_credit_reservations(UUID, UUID, INTERVAL)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sweep_expired_credit_reservations(UUID, UUID, INTERVAL)
  TO service_role;

-- 4. Update reserve_credits: 20m default TTL and atomic sweep of stale pending holds under row lock
CREATE OR REPLACE FUNCTION public.reserve_credits(
  p_account_id UUID,
  p_user_id UUID,
  p_amount NUMERIC(14, 4),
  p_idempotency_key TEXT,
  p_provider TEXT,
  p_model TEXT,
  p_duration_interval INTERVAL DEFAULT INTERVAL '20 minutes'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_claims_raw TEXT;
  v_claims pg_catalog.jsonb;
  v_jwt_role TEXT;
  v_legacy_role TEXT;
  v_account RECORD;
  v_swept RECORD;
  v_existing_res RECORD;
  v_reservation_id UUID;
  v_new_balance NUMERIC(14, 4);
  v_new_reserved NUMERIC(14, 4);
  v_expires_at TIMESTAMPTZ;
BEGIN
  -- 1. Authorization
  v_claims_raw := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('request.jwt.claims', true)), '');
  IF v_claims_raw IS NULL THEN
    RAISE EXCEPTION 'Access denied: credit mutation procedures require service_role privileges.';
  END IF;

  BEGIN
    v_claims := v_claims_raw::pg_catalog.jsonb;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Access denied: credit mutation procedures require service_role privileges.';
  END;

  IF pg_catalog.jsonb_typeof(v_claims) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Access denied: credit mutation procedures require service_role privileges.';
  END IF;

  v_jwt_role := v_claims ->> 'role';
  IF v_jwt_role IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Access denied: credit mutation procedures require service_role privileges.';
  END IF;

  v_legacy_role := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('request.jwt.claim.role', true)), '');
  IF v_legacy_role IS NOT NULL AND v_legacy_role IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Access denied: credit mutation procedures require service_role privileges.';
  END IF;

  -- 2. Input Validation
  IF p_account_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'Invalid parameters: account_id and user_id must not be null.';
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Invalid reservation amount: % (must be strictly greater than zero).', p_amount;
  END IF;

  IF p_idempotency_key IS NULL OR p_idempotency_key = '' THEN
    RAISE EXCEPTION 'Invalid idempotency key: key must not be empty.';
  END IF;

  IF p_provider IS NULL OR p_provider = '' OR p_model IS NULL OR p_model = '' THEN
    RAISE EXCEPTION 'Invalid AI parameters: provider and model must be specified.';
  END IF;

  -- 3. Lock Account Row FOR UPDATE (Level 1 in hierarchy)
  SELECT id, user_id, balance, reserved_balance, lifetime_spent
  INTO v_account
  FROM public.credit_accounts
  WHERE id = p_account_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Credit account not found: %', p_account_id;
  END IF;

  IF v_account.user_id != p_user_id THEN
    RAISE EXCEPTION 'Tenant authorization mismatch: account % does not belong to user %.', p_account_id, p_user_id;
  END IF;

  -- 4. Expire stale pending reservations for this account under the same FOR UPDATE lock
  SELECT swept_count, amount_refunded, new_balance, new_reserved
  INTO v_swept
  FROM public._sweep_expired_credit_reservations_locked(p_account_id, INTERVAL '60 seconds');

  v_account.balance := v_swept.new_balance;
  v_account.reserved_balance := v_swept.new_reserved;

  -- 5. Idempotency Check
  SELECT id, account_id, user_id, amount_reserved, status, provider, model, expires_at
  INTO v_existing_res
  FROM public.credit_reservations
  WHERE account_id = p_account_id AND idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing_res.user_id != p_user_id OR
       v_existing_res.amount_reserved != p_amount OR
       v_existing_res.provider != p_provider OR
       v_existing_res.model != p_model THEN
      RAISE EXCEPTION 'Idempotency conflict: key % already exists with conflicting parameters.', p_idempotency_key;
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'status', 'already_reserved',
      'reservation_id', v_existing_res.id,
      'account_id', v_existing_res.account_id,
      'user_id', v_existing_res.user_id,
      'amount_reserved', v_existing_res.amount_reserved,
      'reservation_status', v_existing_res.status,
      'available_balance', v_account.balance,
      'reserved_balance', v_account.reserved_balance,
      'expires_at', v_existing_res.expires_at
    );
  END IF;

  -- 6. Balance Sufficiency Check (now reflects swept credits)
  IF v_account.balance < p_amount THEN
    RAISE EXCEPTION 'Insufficient credits: account has %, required %.', v_account.balance, p_amount;
  END IF;

  -- 7. Calculate New Balances (default TTL = 20 minutes: 15m max request runtime + 5m margin)
  v_new_balance := v_account.balance - p_amount;
  v_new_reserved := v_account.reserved_balance + p_amount;
  v_expires_at := pg_catalog.now() + COALESCE(p_duration_interval, INTERVAL '20 minutes');

  -- 8. Mutate Account Balances Atomically
  UPDATE public.credit_accounts
  SET balance = v_new_balance,
      reserved_balance = v_new_reserved,
      updated_at = pg_catalog.now()
  WHERE id = p_account_id;

  -- 9. Insert Reservation Record
  INSERT INTO public.credit_reservations (
    account_id, user_id, amount_reserved, amount_settled,
    status, idempotency_key, provider, model, expires_at, created_at, updated_at
  )
  VALUES (
    p_account_id, p_user_id, p_amount, 0.0000,
    'pending', p_idempotency_key, p_provider, p_model, v_expires_at, pg_catalog.now(), pg_catalog.now()
  )
  RETURNING id INTO v_reservation_id;

  -- 10. Append-Only Ledger Entry
  INSERT INTO public.credit_transactions (
    account_id, reservation_id, amount, balance_after,
    transaction_type, idempotency_key, description, created_at
  )
  VALUES (
    p_account_id, v_reservation_id, -p_amount, v_new_balance,
    'usage', 'res_' || p_idempotency_key,
    'Credit Reservation: ' || p_provider || '/' || p_model,
    pg_catalog.now()
  );

  RETURN pg_catalog.jsonb_build_object(
    'status', 'success',
    'reservation_id', v_reservation_id,
    'account_id', p_account_id,
    'user_id', p_user_id,
    'amount_reserved', p_amount,
    'available_balance', v_new_balance,
    'reserved_balance', v_new_reserved,
    'expires_at', v_expires_at
  );
END;
$$;

-- 5. Update settle_credit_reservation: allow settling unswept reservations past expires_at,
--    and keep settling already-swept ('expired') reservations a safe zero-charge no-op.
CREATE OR REPLACE FUNCTION public.settle_credit_reservation(
  p_reservation_id UUID,
  p_actual_usage NUMERIC(14, 4),
  p_user_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_claims_raw TEXT;
  v_claims pg_catalog.jsonb;
  v_jwt_role TEXT;
  v_legacy_role TEXT;
  v_target_account_id UUID;
  v_target_user_id UUID;
  v_reservation RECORD;
  v_account RECORD;
  v_unused NUMERIC(14, 4);
  v_new_balance NUMERIC(14, 4);
  v_new_reserved NUMERIC(14, 4);
  v_new_spent NUMERIC(14, 4);
BEGIN
  -- 1. Authorization
  v_claims_raw := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('request.jwt.claims', true)), '');
  IF v_claims_raw IS NULL THEN
    RAISE EXCEPTION 'Access denied: credit mutation procedures require service_role privileges.';
  END IF;

  BEGIN
    v_claims := v_claims_raw::pg_catalog.jsonb;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Access denied: credit mutation procedures require service_role privileges.';
  END;

  IF pg_catalog.jsonb_typeof(v_claims) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Access denied: credit mutation procedures require service_role privileges.';
  END IF;

  v_jwt_role := v_claims ->> 'role';
  IF v_jwt_role IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Access denied: credit mutation procedures require service_role privileges.';
  END IF;

  v_legacy_role := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('request.jwt.claim.role', true)), '');
  IF v_legacy_role IS NOT NULL AND v_legacy_role IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Access denied: credit mutation procedures require service_role privileges.';
  END IF;

  -- 2. Input Validation
  IF p_reservation_id IS NULL THEN
    RAISE EXCEPTION 'Invalid parameter: reservation_id must not be null.';
  END IF;

  IF p_actual_usage IS NULL OR p_actual_usage < 0 THEN
    RAISE EXCEPTION 'Invalid actual usage: % (usage cannot be negative).', p_actual_usage;
  END IF;

  -- 3. Lookup Reservation Account & Tenant
  SELECT account_id, user_id
  INTO v_target_account_id, v_target_user_id
  FROM public.credit_reservations
  WHERE id = p_reservation_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reservation not found: %', p_reservation_id;
  END IF;

  IF p_user_id IS NOT NULL AND v_target_user_id != p_user_id THEN
    RAISE EXCEPTION 'Tenant authorization mismatch: reservation % does not belong to user %.', p_reservation_id, p_user_id;
  END IF;

  -- 4. Lock Account Row FOR UPDATE (Level 1 in hierarchy)
  SELECT id, user_id, balance, reserved_balance, lifetime_spent
  INTO v_account
  FROM public.credit_accounts
  WHERE id = v_target_account_id
  FOR UPDATE;

  -- 5. Lock Reservation Row FOR UPDATE (Level 2 in hierarchy)
  SELECT id, account_id, user_id, amount_reserved, amount_settled, status, idempotency_key, expires_at
  INTO v_reservation
  FROM public.credit_reservations
  WHERE id = p_reservation_id
  FOR UPDATE;

  -- 6. State transitions
  IF v_reservation.status = 'settled' THEN
    IF v_reservation.amount_settled = p_actual_usage THEN
      RETURN pg_catalog.jsonb_build_object(
        'status', 'already_settled',
        'reservation_id', v_reservation.id,
        'account_id', v_reservation.account_id,
        'user_id', v_reservation.user_id,
        'amount_reserved', v_reservation.amount_reserved,
        'amount_settled', v_reservation.amount_settled,
        'amount_refunded', 0.0000,
        'available_balance', v_account.balance,
        'reserved_balance', v_account.reserved_balance
      );
    ELSE
      RAISE EXCEPTION 'Invalid state transition: reservation % is already settled with different usage (settled: %, requested: %).',
        p_reservation_id, v_reservation.amount_settled, p_actual_usage;
    END IF;
  END IF;

  IF v_reservation.status = 'cancelled' THEN
    RAISE EXCEPTION 'Invalid state transition: cannot settle cancelled reservation %.', p_reservation_id;
  END IF;

  -- Already-swept reservation -> safe no-op (no double charge, no negative balance)
  IF v_reservation.status = 'expired' THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'already_expired',
      'reservation_id', v_reservation.id,
      'account_id', v_reservation.account_id,
      'user_id', v_reservation.user_id,
      'amount_reserved', v_reservation.amount_reserved,
      'amount_settled', 0.0000,
      'amount_refunded', 0.0000,
      'available_balance', v_account.balance,
      'reserved_balance', v_account.reserved_balance,
      'message', 'Reservation has expired and was already refunded.'
    );
  END IF;

  IF p_actual_usage > v_reservation.amount_reserved THEN
    RAISE EXCEPTION 'Actual usage (%) exceeds reserved amount (%).', p_actual_usage, v_reservation.amount_reserved;
  END IF;

  -- 7. Normal Settlement Accounting (applies even if past expires_at when not yet swept)
  v_unused := v_reservation.amount_reserved - p_actual_usage;
  v_new_balance := v_account.balance + v_unused;
  v_new_reserved := GREATEST(0.0000, v_account.reserved_balance - v_reservation.amount_reserved);
  v_new_spent := v_account.lifetime_spent + p_actual_usage;

  UPDATE public.credit_accounts
  SET balance = v_new_balance,
      reserved_balance = v_new_reserved,
      lifetime_spent = v_new_spent,
      updated_at = pg_catalog.now()
  WHERE id = v_account.id;

  UPDATE public.credit_reservations
  SET amount_settled = p_actual_usage,
      status = 'settled',
      updated_at = pg_catalog.now()
  WHERE id = p_reservation_id;

  IF v_unused > 0 THEN
    INSERT INTO public.credit_transactions (
      account_id, reservation_id, amount, balance_after,
      transaction_type, idempotency_key, description, created_at
    )
    VALUES (
      v_account.id, p_reservation_id, v_unused, v_new_balance,
      'refund', 'settle_' || v_reservation.idempotency_key,
      'Settlement Refund: ' || v_unused || ' unused credits returned (actual charge: ' || p_actual_usage || ')',
      pg_catalog.now()
    );
  ELSE
    INSERT INTO public.credit_transactions (
      account_id, reservation_id, amount, balance_after,
      transaction_type, idempotency_key, description, created_at
    )
    VALUES (
      v_account.id, p_reservation_id, 0.0000, v_new_balance,
      'usage', 'settle_' || v_reservation.idempotency_key,
      'Settlement Confirmed: 100% of reserved credits utilized (actual charge: ' || p_actual_usage || ')',
      pg_catalog.now()
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'status', 'success',
    'reservation_id', p_reservation_id,
    'account_id', v_account.id,
    'user_id', v_reservation.user_id,
    'amount_reserved', v_reservation.amount_reserved,
    'amount_settled', p_actual_usage,
    'amount_refunded', v_unused,
    'available_balance', v_new_balance,
    'reserved_balance', v_new_reserved
  );
END;
$$;
