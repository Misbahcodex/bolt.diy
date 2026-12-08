-- ==============================================================================
-- ORIX STUDIO — SERVER-TRACKED CHAT TURNS FOR CONTINUATIONS, RATE LIMITS & BILLING
-- Migration: 20261208000002_chat_turns.sql
-- Target: Supabase PostgreSQL 15+ / 17+ (PostgREST v12+)
-- ==============================================================================

-- 1. Server-tracked turns table
CREATE TABLE public.chat_turns (
  turn_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  tier SMALLINT NOT NULL CHECK (tier IN (1, 2, 3)),
  credits_charged NUMERIC(14, 4) NOT NULL DEFAULT 0.0000 CHECK (credits_charged >= 0),
  continuation_count INTEGER NOT NULL DEFAULT 0 CHECK (continuation_count >= 0),
  total_input_tokens INTEGER NOT NULL DEFAULT 0 CHECK (total_input_tokens >= 0),
  total_output_tokens INTEGER NOT NULL DEFAULT 0 CHECK (total_output_tokens >= 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'budget_exceeded', 'failed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + INTERVAL '30 minutes')
);

CREATE INDEX idx_chat_turns_user_created ON public.chat_turns(user_id, created_at DESC);
CREATE INDEX idx_chat_turns_status_expires ON public.chat_turns(status, expires_at) WHERE status = 'active';

-- 2. Link API audit logs to chat_turns for billed vs actual token cost reconciliation
ALTER TABLE public.api_audit_logs
  ADD COLUMN IF NOT EXISTS turn_id UUID REFERENCES public.chat_turns(turn_id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_api_audit_logs_turn ON public.api_audit_logs(turn_id);

-- 3. Row-Level Security & Least-Privilege Grants
ALTER TABLE public.chat_turns ENABLE ROW LEVEL SECURITY;

CREATE POLICY "chat_turns_select_own" ON public.chat_turns
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

REVOKE ALL ON public.chat_turns FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.chat_turns TO authenticated;
GRANT ALL ON public.chat_turns TO service_role;

GRANT SELECT (turn_id) ON public.api_audit_logs TO authenticated;

-- 4. Service-role-only atomic RPCs (fail-closed request.jwt.claims verification)

CREATE OR REPLACE FUNCTION public.create_chat_turn(
  p_user_id UUID,
  p_tier SMALLINT,
  p_credits_charged NUMERIC DEFAULT 0.0000,
  p_ttl_minutes INTEGER DEFAULT 30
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
  v_row public.chat_turns%ROWTYPE;
BEGIN
  v_claims_raw := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('request.jwt.claims', true)), '');
  IF v_claims_raw IS NULL THEN
    RAISE EXCEPTION 'Access denied: chat turn procedures require service_role privileges.';
  END IF;

  BEGIN
    v_claims := v_claims_raw::pg_catalog.jsonb;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Access denied: chat turn procedures require service_role privileges.';
  END;

  IF pg_catalog.jsonb_typeof(v_claims) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Access denied: chat turn procedures require service_role privileges.';
  END IF;

  v_jwt_role := v_claims ->> 'role';
  IF v_jwt_role IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Access denied: chat turn procedures require service_role privileges.';
  END IF;

  v_legacy_role := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('request.jwt.claim.role', true)), '');
  IF v_legacy_role IS NOT NULL AND v_legacy_role IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Access denied: chat turn procedures require service_role privileges.';
  END IF;

  IF p_user_id IS NULL OR p_tier NOT IN (1, 2, 3) OR p_credits_charged < 0 OR p_ttl_minutes <= 0 THEN
    RAISE EXCEPTION 'Invalid parameters for create_chat_turn.';
  END IF;

  INSERT INTO public.chat_turns (
    user_id,
    tier,
    credits_charged,
    expires_at
  )
  VALUES (
    p_user_id,
    p_tier,
    pg_catalog.round(p_credits_charged, 4),
    pg_catalog.now() + pg_catalog.make_interval(mins => p_ttl_minutes)
  )
  RETURNING * INTO v_row;

  RETURN pg_catalog.jsonb_build_object(
    'turn_id', v_row.turn_id,
    'user_id', v_row.user_id,
    'tier', v_row.tier,
    'credits_charged', v_row.credits_charged,
    'continuation_count', v_row.continuation_count,
    'total_input_tokens', v_row.total_input_tokens,
    'total_output_tokens', v_row.total_output_tokens,
    'status', v_row.status,
    'created_at', v_row.created_at,
    'expires_at', v_row.expires_at
  );
END;
$$;

-- Atomically verifies ownership, active status, expiration, and continuation_count < p_max_continuations,
-- increments continuation_count, and returns the turn record (including tier). Returns NULL if any check fails.
CREATE OR REPLACE FUNCTION public.claim_chat_turn_continuation(
  p_turn_id UUID,
  p_user_id UUID,
  p_max_continuations INTEGER DEFAULT 40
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
  v_row public.chat_turns%ROWTYPE;
BEGIN
  v_claims_raw := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('request.jwt.claims', true)), '');
  IF v_claims_raw IS NULL THEN
    RAISE EXCEPTION 'Access denied: chat turn procedures require service_role privileges.';
  END IF;

  BEGIN
    v_claims := v_claims_raw::pg_catalog.jsonb;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Access denied: chat turn procedures require service_role privileges.';
  END;

  IF pg_catalog.jsonb_typeof(v_claims) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Access denied: chat turn procedures require service_role privileges.';
  END IF;

  v_jwt_role := v_claims ->> 'role';
  IF v_jwt_role IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Access denied: chat turn procedures require service_role privileges.';
  END IF;

  v_legacy_role := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('request.jwt.claim.role', true)), '');
  IF v_legacy_role IS NOT NULL AND v_legacy_role IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Access denied: chat turn procedures require service_role privileges.';
  END IF;

  IF p_turn_id IS NULL OR p_user_id IS NULL OR p_max_continuations <= 0 THEN
    RETURN NULL;
  END IF;

  UPDATE public.chat_turns ct
  SET continuation_count = ct.continuation_count + 1
  WHERE ct.turn_id = p_turn_id
    AND ct.user_id = p_user_id
    AND ct.status = 'active'
    AND ct.expires_at > pg_catalog.now()
    AND ct.continuation_count < p_max_continuations
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'turn_id', v_row.turn_id,
    'user_id', v_row.user_id,
    'tier', v_row.tier,
    'credits_charged', v_row.credits_charged,
    'continuation_count', v_row.continuation_count,
    'total_input_tokens', v_row.total_input_tokens,
    'total_output_tokens', v_row.total_output_tokens,
    'status', v_row.status,
    'created_at', v_row.created_at,
    'expires_at', v_row.expires_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_chat_turn_budget_exceeded(
  p_turn_id UUID,
  p_user_id UUID,
  p_max_continuations INTEGER DEFAULT 40,
  p_max_tokens INTEGER DEFAULT 500000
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
  v_row public.chat_turns%ROWTYPE;
BEGIN
  v_claims_raw := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('request.jwt.claims', true)), '');
  IF v_claims_raw IS NULL THEN
    RAISE EXCEPTION 'Access denied: chat turn procedures require service_role privileges.';
  END IF;

  BEGIN
    v_claims := v_claims_raw::pg_catalog.jsonb;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Access denied: chat turn procedures require service_role privileges.';
  END;

  IF pg_catalog.jsonb_typeof(v_claims) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Access denied: chat turn procedures require service_role privileges.';
  END IF;

  v_jwt_role := v_claims ->> 'role';
  IF v_jwt_role IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Access denied: chat turn procedures require service_role privileges.';
  END IF;

  v_legacy_role := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('request.jwt.claim.role', true)), '');
  IF v_legacy_role IS NOT NULL AND v_legacy_role IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Access denied: chat turn procedures require service_role privileges.';
  END IF;

  IF p_turn_id IS NULL OR p_user_id IS NULL THEN
    RETURN NULL;
  END IF;

  UPDATE public.chat_turns ct
  SET status = 'budget_exceeded'
  WHERE ct.turn_id = p_turn_id
    AND ct.user_id = p_user_id
    AND ct.expires_at > pg_catalog.now()
    AND (
      ct.status = 'budget_exceeded'
      OR (
        ct.status = 'active'
        AND (
          ct.continuation_count >= p_max_continuations
          OR (ct.total_input_tokens + ct.total_output_tokens) >= p_max_tokens
        )
      )
    )
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'turn_id', v_row.turn_id,
    'user_id', v_row.user_id,
    'tier', v_row.tier,
    'credits_charged', v_row.credits_charged,
    'continuation_count', v_row.continuation_count,
    'total_input_tokens', v_row.total_input_tokens,
    'total_output_tokens', v_row.total_output_tokens,
    'status', v_row.status,
    'created_at', v_row.created_at,
    'expires_at', v_row.expires_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.add_chat_turn_usage(
  p_turn_id UUID,
  p_user_id UUID,
  p_input_tokens INTEGER DEFAULT 0,
  p_output_tokens INTEGER DEFAULT 0,
  p_max_tokens INTEGER DEFAULT 500000,
  p_terminal_status TEXT DEFAULT NULL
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
  v_row public.chat_turns%ROWTYPE;
BEGIN
  v_claims_raw := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('request.jwt.claims', true)), '');
  IF v_claims_raw IS NULL THEN
    RAISE EXCEPTION 'Access denied: chat turn procedures require service_role privileges.';
  END IF;

  BEGIN
    v_claims := v_claims_raw::pg_catalog.jsonb;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Access denied: chat turn procedures require service_role privileges.';
  END;

  IF pg_catalog.jsonb_typeof(v_claims) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Access denied: chat turn procedures require service_role privileges.';
  END IF;

  v_jwt_role := v_claims ->> 'role';
  IF v_jwt_role IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Access denied: chat turn procedures require service_role privileges.';
  END IF;

  v_legacy_role := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('request.jwt.claim.role', true)), '');
  IF v_legacy_role IS NOT NULL AND v_legacy_role IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Access denied: chat turn procedures require service_role privileges.';
  END IF;

  IF p_turn_id IS NULL OR p_user_id IS NULL THEN
    RETURN NULL;
  END IF;

  IF p_terminal_status IS NOT NULL AND p_terminal_status NOT IN ('completed', 'budget_exceeded', 'failed') THEN
    RAISE EXCEPTION 'Invalid terminal status: %', p_terminal_status;
  END IF;

  UPDATE public.chat_turns ct
  SET
    total_input_tokens = ct.total_input_tokens + GREATEST(0, COALESCE(p_input_tokens, 0)),
    total_output_tokens = ct.total_output_tokens + GREATEST(0, COALESCE(p_output_tokens, 0)),
    status = CASE
      WHEN p_terminal_status IS NOT NULL THEN p_terminal_status
      WHEN (ct.total_input_tokens + GREATEST(0, COALESCE(p_input_tokens, 0)) + ct.total_output_tokens + GREATEST(0, COALESCE(p_output_tokens, 0))) >= p_max_tokens THEN 'budget_exceeded'
      ELSE ct.status
    END
  WHERE ct.turn_id = p_turn_id
    AND ct.user_id = p_user_id
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'turn_id', v_row.turn_id,
    'user_id', v_row.user_id,
    'tier', v_row.tier,
    'credits_charged', v_row.credits_charged,
    'continuation_count', v_row.continuation_count,
    'total_input_tokens', v_row.total_input_tokens,
    'total_output_tokens', v_row.total_output_tokens,
    'status', v_row.status,
    'created_at', v_row.created_at,
    'expires_at', v_row.expires_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_chat_turn(UUID, SMALLINT, NUMERIC, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_chat_turn(UUID, SMALLINT, NUMERIC, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.claim_chat_turn_continuation(UUID, UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_chat_turn_continuation(UUID, UUID, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.mark_chat_turn_budget_exceeded(UUID, UUID, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_chat_turn_budget_exceeded(UUID, UUID, INTEGER, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.add_chat_turn_usage(UUID, UUID, INTEGER, INTEGER, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.add_chat_turn_usage(UUID, UUID, INTEGER, INTEGER, INTEGER, TEXT) TO service_role;
