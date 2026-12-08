-- ==============================================================================
-- ORIX STUDIO — IDEMPOTENT PRE-MIGRATION USER BACKFILL & ENSURE ACCOUNT RPC
-- Migration: 20261208000001_backfill_and_ensure_user_account.sql
-- Subsystem: Auth Profile & Credit Account Provisioning
-- Target: Supabase PostgreSQL 15+ / 17+ (PostgREST v12+)
-- ==============================================================================
--
-- Purpose:
--   1. Backfill `public.profiles`, `public.credit_accounts`, and welcome bonus
--      `public.credit_transactions` idempotently for any existing `auth.users` rows
--      created before `20261124000001_core_schema.sql` (`handle_new_user`) was applied.
--   2. Provide `public.ensure_user_account_and_credits(p_user_id UUID)` restricted
--      exclusively to `service_role` (fail-closed `request.jwt.claims` JSON role
--      verification) so application reads/reservations never fail or double-grant
--      when provisioning a missing profile or credit account.
-- ==============================================================================

-- 1. Idempotent backfill for pre-migration auth.users accounts
DO $$
DECLARE
  c_initial_credit_grant CONSTANT NUMERIC(14, 4) := 100.0000;
BEGIN
  -- Step 1: Ensure every auth.users row with a non-empty email has a public.profiles row
  INSERT INTO public.profiles (id, email, full_name, avatar_url, country, plan_tier)
  SELECT
    u.id,
    u.email,
    COALESCE(
      NULLIF(pg_catalog.btrim(u.raw_user_meta_data->>'full_name'), ''),
      NULLIF(pg_catalog.btrim(u.raw_user_meta_data->>'name'), ''),
      pg_catalog.split_part(u.email, '@', 1)
    ),
    COALESCE(NULLIF(pg_catalog.btrim(u.raw_user_meta_data->>'avatar_url'), ''), '/avatars/default-avatar.svg'),
    COALESCE(NULLIF(pg_catalog.btrim(u.raw_user_meta_data->>'country'), ''), 'PK'),
    'free'
  FROM auth.users u
  WHERE u.email IS NOT NULL
    AND pg_catalog.btrim(u.email) <> ''
  ON CONFLICT (id) DO NOTHING;

  -- Step 2: Ensure every profile backed by auth.users has a credit_accounts row,
  -- and record the welcome bonus ledger entry only for newly inserted accounts.
  WITH inserted_accounts AS (
    INSERT INTO public.credit_accounts (user_id, balance, lifetime_granted)
    SELECT p.id, c_initial_credit_grant, c_initial_credit_grant
    FROM public.profiles p
    INNER JOIN auth.users u ON u.id = p.id
    WHERE u.email IS NOT NULL
      AND pg_catalog.btrim(u.email) <> ''
      AND NOT EXISTS (
        SELECT 1
        FROM public.credit_accounts ca
        WHERE ca.user_id = p.id
      )
    ON CONFLICT (user_id) DO NOTHING
    RETURNING id, user_id
  )
  INSERT INTO public.credit_transactions (
    account_id, amount, balance_after, transaction_type, idempotency_key, description
  )
  SELECT
    ia.id,
    c_initial_credit_grant,
    c_initial_credit_grant,
    'bonus',
    'welcome_bonus_' || ia.user_id::TEXT,
    'Initial Free Starting Credits'
  FROM inserted_accounts ia
  ON CONFLICT (account_id, idempotency_key) DO NOTHING;
END $$;

-- 2. Service-role-only idempotent account/credit provisioning RPC
CREATE OR REPLACE FUNCTION public.ensure_user_account_and_credits(
  p_user_id UUID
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
  v_user RECORD;
  v_account RECORD;
  v_provisioned BOOLEAN := false;
  c_initial_credit_grant CONSTANT NUMERIC(14, 4) := 100.0000;
BEGIN
  -- Fail-Closed Service-Role JWT Claims Verification (PG17 / PostgREST v12+)
  v_claims_raw := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('request.jwt.claims', true)), '');
  IF v_claims_raw IS NULL THEN
    RAISE EXCEPTION 'Access denied: account provisioning procedures require service_role privileges.';
  END IF;

  BEGIN
    v_claims := v_claims_raw::pg_catalog.jsonb;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Access denied: account provisioning procedures require service_role privileges.';
  END;

  IF pg_catalog.jsonb_typeof(v_claims) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Access denied: account provisioning procedures require service_role privileges.';
  END IF;

  v_jwt_role := v_claims ->> 'role';
  IF v_jwt_role IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Access denied: account provisioning procedures require service_role privileges.';
  END IF;

  v_legacy_role := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('request.jwt.claim.role', true)), '');
  IF v_legacy_role IS NOT NULL AND v_legacy_role IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Access denied: account provisioning procedures require service_role privileges.';
  END IF;

  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'Invalid parameters: user_id must not be null.';
  END IF;

  -- Serialize provisioning per user_id inside the current transaction
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_user_id::TEXT));

  -- Authoritative lookup from auth.users
  SELECT id, email, raw_user_meta_data
  INTO v_user
  FROM auth.users
  WHERE id = p_user_id;

  IF NOT FOUND OR v_user.email IS NULL OR pg_catalog.btrim(v_user.email) = '' THEN
    RAISE EXCEPTION 'User not found or missing authoritative email: %', p_user_id;
  END IF;

  -- Ensure public.profiles exists (no overwrite if already present)
  INSERT INTO public.profiles (id, email, full_name, avatar_url, country, plan_tier)
  VALUES (
    v_user.id,
    v_user.email,
    COALESCE(
      NULLIF(pg_catalog.btrim(v_user.raw_user_meta_data->>'full_name'), ''),
      NULLIF(pg_catalog.btrim(v_user.raw_user_meta_data->>'name'), ''),
      pg_catalog.split_part(v_user.email, '@', 1)
    ),
    COALESCE(NULLIF(pg_catalog.btrim(v_user.raw_user_meta_data->>'avatar_url'), ''), '/avatars/default-avatar.svg'),
    COALESCE(NULLIF(pg_catalog.btrim(v_user.raw_user_meta_data->>'country'), ''), 'PK'),
    'free'
  )
  ON CONFLICT (id) DO NOTHING;

  -- Fast path: return existing credit_accounts row untouched
  SELECT id, user_id, balance, reserved_balance, lifetime_granted, lifetime_spent, last_refill_at, updated_at
  INTO v_account
  FROM public.credit_accounts
  WHERE user_id = p_user_id;

  IF NOT FOUND THEN
    INSERT INTO public.credit_accounts (user_id, balance, lifetime_granted)
    VALUES (p_user_id, c_initial_credit_grant, c_initial_credit_grant)
    ON CONFLICT (user_id) DO NOTHING
    RETURNING id, user_id, balance, reserved_balance, lifetime_granted, lifetime_spent, last_refill_at, updated_at
    INTO v_account;

    IF FOUND THEN
      v_provisioned := true;
      INSERT INTO public.credit_transactions (
        account_id, amount, balance_after, transaction_type, idempotency_key, description
      )
      VALUES (
        v_account.id,
        c_initial_credit_grant,
        c_initial_credit_grant,
        'bonus',
        'welcome_bonus_' || p_user_id::TEXT,
        'Initial Free Starting Credits'
      )
      ON CONFLICT (account_id, idempotency_key) DO NOTHING;
    ELSE
      SELECT id, user_id, balance, reserved_balance, lifetime_granted, lifetime_spent, last_refill_at, updated_at
      INTO v_account
      FROM public.credit_accounts
      WHERE user_id = p_user_id;
    END IF;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'id', v_account.id,
    'user_id', v_account.user_id,
    'balance', v_account.balance,
    'reserved_balance', v_account.reserved_balance,
    'lifetime_granted', v_account.lifetime_granted,
    'lifetime_spent', v_account.lifetime_spent,
    'last_refill_at', v_account.last_refill_at,
    'updated_at', v_account.updated_at,
    'provisioned', v_provisioned
  );
END;
$$;

REVOKE ALL ON FUNCTION public.ensure_user_account_and_credits(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_user_account_and_credits(UUID) TO service_role;
