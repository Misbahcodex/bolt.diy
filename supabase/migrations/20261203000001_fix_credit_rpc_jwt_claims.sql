-- ==============================================================================
-- ORIX STUDIO — FIX CREDIT RPC JWT CLAIMS AUTHORIZATION (POSTGRESQL 17)
-- Migration: 20261203000001_fix_credit_rpc_jwt_claims.sql
-- Subsystem: Two-Phase Credit Engine (Reserve, Settle, Cancel)
-- Target: Supabase PostgreSQL 15+ / 17+ (PostgREST v12+)
-- Version: 1.3.0 (Fail-Closed request.jwt.claims JSON Service-Role Verification)
-- ==============================================================================
--
-- Root Cause Fixed:
--   20261124000002_credit_lifecycle.sql checked current_setting('request.jwt.claim.role', true)
--   with a SESSION_USER fallback. On Supabase PostgreSQL 17 / PostgREST v12+, PostgREST
--   populates JWT claims in 'request.jwt.claims' JSON while leaving 'request.jwt.claim.role'
--   empty/unset and keeping SESSION_USER = 'authenticator', causing valid service_role RPCs
--   to fail with P0001.
--
-- Security Model Preserved:
--   - SECURITY DEFINER with restricted SET search_path = ''
--   - Strict fail-closed extraction of 'role' from request.jwt.claims JSONB object
--   - Rejects missing, empty, whitespace-only, malformed, non-object, or non-service_role claims
--   - Never trusts CURRENT_USER, SESSION_USER, or caller-supplied function arguments
--   - Preserves REVOKE ALL FROM PUBLIC, anon, authenticated and GRANT EXECUTE TO service_role
--   - Preserves all locking order, idempotency, expiration, and ledger invariants verbatim
-- ==============================================================================

-- ==============================================================================
-- 1. FUNCTION: reserve_credits()
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.reserve_credits(
  p_account_id UUID,
  p_user_id UUID,
  p_amount NUMERIC(14, 4),
  p_idempotency_key TEXT,
  p_provider TEXT,
  p_model TEXT,
  p_duration_interval INTERVAL DEFAULT INTERVAL '10 minutes'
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
  v_existing_res RECORD;
  v_reservation_id UUID;
  v_new_balance NUMERIC(14, 4);
  v_new_reserved NUMERIC(14, 4);
  v_expires_at TIMESTAMPTZ;
BEGIN
  -- 1. Authorization: Fail-Closed Service-Role JWT Claims Verification
  -- In SECURITY DEFINER functions, CURRENT_USER switches to the function owner ('postgres')
  -- and under PostgREST SESSION_USER is 'authenticator'. Therefore we authorize strictly
  -- from the verified PostgREST 'request.jwt.claims' JSON object.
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

  -- Defense-in-depth: if legacy claim.role GUC is also populated, reject contradictory roles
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

  -- 3. Lock Account Row FOR UPDATE (Consistent lock ordering: Level 1)
  -- Locking Level 1 first serializes reservations per account and eliminates concurrency race conditions.
  SELECT id, user_id, balance, reserved_balance, lifetime_spent
  INTO v_account
  FROM public.credit_accounts
  WHERE id = p_account_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Credit account not found: %', p_account_id;
  END IF;

  -- Tenant Isolation Check: verify account belongs to user
  IF v_account.user_id != p_user_id THEN
    RAISE EXCEPTION 'Tenant authorization mismatch: account % does not belong to user %.', p_account_id, p_user_id;
  END IF;

  -- 4. Idempotency Check: Under the account lock, check if reservation already exists
  SELECT id, account_id, user_id, amount_reserved, status, provider, model, expires_at
  INTO v_existing_res
  FROM public.credit_reservations
  WHERE account_id = p_account_id AND idempotency_key = p_idempotency_key;

  IF FOUND THEN
    -- Verify parameter match to detect key collisions / misuse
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

  -- 5. Balance Sufficiency Check
  IF v_account.balance < p_amount THEN
    RAISE EXCEPTION 'Insufficient credits: account has %, required %.', v_account.balance, p_amount;
  END IF;

  -- 6. Calculate New Balances
  v_new_balance := v_account.balance - p_amount;
  v_new_reserved := v_account.reserved_balance + p_amount;
  v_expires_at := pg_catalog.now() + COALESCE(p_duration_interval, INTERVAL '10 minutes');

  -- 7. Mutate Account Balances Atomically
  UPDATE public.credit_accounts
  SET balance = v_new_balance,
      reserved_balance = v_new_reserved,
      updated_at = pg_catalog.now()
  WHERE id = p_account_id;

  -- 8. Insert Reservation Record
  INSERT INTO public.credit_reservations (
    account_id, user_id, amount_reserved, amount_settled,
    status, idempotency_key, provider, model, expires_at, created_at, updated_at
  )
  VALUES (
    p_account_id, p_user_id, p_amount, 0.0000,
    'pending', p_idempotency_key, p_provider, p_model, v_expires_at, pg_catalog.now(), pg_catalog.now()
  )
  RETURNING id INTO v_reservation_id;

  -- 9. Write Corresponding Ledger Entry (Append-Only)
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

  -- 10. Return Result Payload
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

-- ==============================================================================
-- 2. FUNCTION: settle_credit_reservation()
-- ==============================================================================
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
  -- 1. Authorization: Fail-Closed Service-Role JWT Claims Verification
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

  -- 3. Query Target Reservation to identify account and tenant
  SELECT account_id, user_id
  INTO v_target_account_id, v_target_user_id
  FROM public.credit_reservations
  WHERE id = p_reservation_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reservation not found: %', p_reservation_id;
  END IF;

  -- Tenant Isolation Check: verify user matches if specified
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

  -- 6. Idempotent Retry & State Validation (under locks)
  IF v_reservation.status = 'settled' THEN
    IF v_reservation.amount_settled = p_actual_usage THEN
      -- Safe idempotent retry with identical usage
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

  -- If reservation was already transitioned to expired, return already_expired cleanly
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

  -- Usage Boundary Check
  IF p_actual_usage > v_reservation.amount_reserved THEN
    RAISE EXCEPTION 'Actual usage (%) exceeds reserved amount (%).', p_actual_usage, v_reservation.amount_reserved;
  END IF;

  -- 7. Safe Expiration Handling: If reservation expired while pending, atomically refund and commit
  -- We do NOT raise an exception here because doing so would roll back the refund!
  -- Instead, we commit the 'expired' transition, refund 100% of credits, record the ledger entry,
  -- and return a structured 'expired' response. Subsequent settlement calls cannot charge this reservation.
  IF v_reservation.expires_at < pg_catalog.now() THEN
    v_new_balance := v_account.balance + v_reservation.amount_reserved;
    v_new_reserved := GREATEST(0.0000, v_account.reserved_balance - v_reservation.amount_reserved);

    UPDATE public.credit_accounts
    SET balance = v_new_balance,
        reserved_balance = v_new_reserved,
        updated_at = pg_catalog.now()
    WHERE id = v_account.id;

    UPDATE public.credit_reservations
    SET status = 'expired',
        amount_settled = 0.0000,
        updated_at = pg_catalog.now()
    WHERE id = p_reservation_id;

    INSERT INTO public.credit_transactions (
      account_id, reservation_id, amount, balance_after,
      transaction_type, idempotency_key, description, created_at
    )
    VALUES (
      v_account.id, p_reservation_id, v_reservation.amount_reserved, v_new_balance,
      'refund', 'expire_refund_' || v_reservation.idempotency_key,
      'Expired Reservation Refund: ' || v_reservation.amount_reserved || ' credits returned',
      pg_catalog.now()
    );

    RETURN pg_catalog.jsonb_build_object(
      'status', 'expired',
      'reservation_id', p_reservation_id,
      'account_id', v_account.id,
      'user_id', v_reservation.user_id,
      'amount_reserved', v_reservation.amount_reserved,
      'amount_settled', 0.0000,
      'amount_refunded', v_reservation.amount_reserved,
      'available_balance', v_new_balance,
      'reserved_balance', v_new_reserved,
      'message', 'Reservation expired and held credits were automatically refunded.'
    );
  END IF;

  -- 8. Normal Settlement Accounting
  v_unused := v_reservation.amount_reserved - p_actual_usage;
  v_new_balance := v_account.balance + v_unused;
  v_new_reserved := GREATEST(0.0000, v_account.reserved_balance - v_reservation.amount_reserved);
  v_new_spent := v_account.lifetime_spent + p_actual_usage;

  -- 9. Mutate Account Balances Atomically
  UPDATE public.credit_accounts
  SET balance = v_new_balance,
      reserved_balance = v_new_reserved,
      lifetime_spent = v_new_spent,
      updated_at = pg_catalog.now()
  WHERE id = v_account.id;

  -- 10. Update Reservation Status
  UPDATE public.credit_reservations
  SET amount_settled = p_actual_usage,
      status = 'settled',
      updated_at = pg_catalog.now()
  WHERE id = p_reservation_id;

  -- 11. Record Settlement Ledger Entry
  -- If unused credits were refunded, record as 'refund' with positive amount.
  -- If 100% utilized, record confirmation entry with 0 amount to ensure full audit completeness.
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
      'Settlement Confirmed: ' || p_actual_usage || ' credits charged (100% utilized)',
      pg_catalog.now()
    );
  END IF;

  -- 12. Return Settlement Payload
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

-- ==============================================================================
-- 3. FUNCTION: cancel_credit_reservation()
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.cancel_credit_reservation(
  p_reservation_id UUID,
  p_user_id UUID DEFAULT NULL,
  p_reason TEXT DEFAULT 'Operation cancelled'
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
  v_new_balance NUMERIC(14, 4);
  v_new_reserved NUMERIC(14, 4);
BEGIN
  -- 1. Authorization: Fail-Closed Service-Role JWT Claims Verification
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

  -- 3. Query Target Reservation to identify account and tenant
  SELECT account_id, user_id
  INTO v_target_account_id, v_target_user_id
  FROM public.credit_reservations
  WHERE id = p_reservation_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reservation not found: %', p_reservation_id;
  END IF;

  -- Tenant Isolation Check: verify user matches if specified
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
  SELECT id, account_id, user_id, amount_reserved, amount_settled, status, idempotency_key
  INTO v_reservation
  FROM public.credit_reservations
  WHERE id = p_reservation_id
  FOR UPDATE;

  -- 6. Idempotent Retry & State Validation (under locks)
  IF v_reservation.status = 'cancelled' THEN
    -- Safe idempotent retry: already cancelled, do not refund twice
    RETURN pg_catalog.jsonb_build_object(
      'status', 'already_cancelled',
      'reservation_id', v_reservation.id,
      'account_id', v_reservation.account_id,
      'user_id', v_reservation.user_id,
      'amount_reserved', v_reservation.amount_reserved,
      'amount_refunded', 0.0000,
      'available_balance', v_account.balance,
      'reserved_balance', v_account.reserved_balance
    );
  END IF;

  IF v_reservation.status = 'settled' THEN
    RAISE EXCEPTION 'Invalid state transition: cannot cancel already-settled reservation %.', p_reservation_id;
  END IF;

  IF v_reservation.status = 'expired' THEN
    -- If already marked expired, the credits were refunded when it expired.
    RETURN pg_catalog.jsonb_build_object(
      'status', 'already_expired',
      'reservation_id', v_reservation.id,
      'account_id', v_reservation.account_id,
      'user_id', v_reservation.user_id,
      'amount_reserved', v_reservation.amount_reserved,
      'amount_refunded', 0.0000,
      'available_balance', v_account.balance,
      'reserved_balance', v_account.reserved_balance
    );
  END IF;

  -- 7. Calculate Balances
  v_new_balance := v_account.balance + v_reservation.amount_reserved;
  v_new_reserved := GREATEST(0.0000, v_account.reserved_balance - v_reservation.amount_reserved);

  -- 8. Mutate Account Balances Atomically
  UPDATE public.credit_accounts
  SET balance = v_new_balance,
      reserved_balance = v_new_reserved,
      updated_at = pg_catalog.now()
  WHERE id = v_account.id;

  -- 9. Update Reservation Status
  UPDATE public.credit_reservations
  SET status = 'cancelled',
      amount_settled = 0.0000,
      updated_at = pg_catalog.now()
  WHERE id = p_reservation_id;

  -- 10. Record Cancellation Refund Ledger Entry
  INSERT INTO public.credit_transactions (
    account_id, reservation_id, amount, balance_after,
    transaction_type, idempotency_key, description, created_at
  )
  VALUES (
    v_account.id, p_reservation_id, v_reservation.amount_reserved, v_new_balance,
    'refund', 'cancel_' || v_reservation.idempotency_key,
    'Cancellation Refund: ' || v_reservation.amount_reserved || ' credits released (' || COALESCE(p_reason, 'Operation cancelled') || ')',
    pg_catalog.now()
  );

  -- 11. Return Cancellation Payload
  RETURN pg_catalog.jsonb_build_object(
    'status', 'success',
    'reservation_id', p_reservation_id,
    'account_id', v_account.id,
    'user_id', v_reservation.user_id,
    'amount_reserved', v_reservation.amount_reserved,
    'amount_refunded', v_reservation.amount_reserved,
    'available_balance', v_new_balance,
    'reserved_balance', v_new_reserved
  );
END;
$$;

-- ==============================================================================
-- 4. PERMISSIONS & LEAST PRIVILEGE LOCKDOWN (RE-ASSERTED)
-- ==============================================================================
REVOKE ALL ON FUNCTION public.reserve_credits(UUID, UUID, NUMERIC, TEXT, TEXT, TEXT, INTERVAL) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.settle_credit_reservation(UUID, NUMERIC, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_credit_reservation(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.reserve_credits(UUID, UUID, NUMERIC, TEXT, TEXT, TEXT, INTERVAL) TO service_role;
GRANT EXECUTE ON FUNCTION public.settle_credit_reservation(UUID, NUMERIC, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.cancel_credit_reservation(UUID, UUID, TEXT) TO service_role;
