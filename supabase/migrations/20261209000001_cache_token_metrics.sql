-- ============================================================================
-- MIGRATION: 20261209000001_cache_token_metrics
-- Purpose: Record DeepSeek/provider prompt cache-hit and cache-miss tokens
--          per request in api_audit_logs and atomically in chat_turns totals.
-- ============================================================================

-- 1. Add cache token breakdown columns to api_audit_logs
ALTER TABLE public.api_audit_logs
  ADD COLUMN IF NOT EXISTS cache_hit_tokens INTEGER NOT NULL DEFAULT 0 CHECK (cache_hit_tokens >= 0),
  ADD COLUMN IF NOT EXISTS cache_miss_tokens INTEGER NOT NULL DEFAULT 0 CHECK (cache_miss_tokens >= 0);

GRANT SELECT (cache_hit_tokens, cache_miss_tokens) ON public.api_audit_logs TO authenticated;

-- 2. Add cache token breakdown totals to chat_turns
ALTER TABLE public.chat_turns
  ADD COLUMN IF NOT EXISTS total_cache_hit_tokens INTEGER NOT NULL DEFAULT 0 CHECK (total_cache_hit_tokens >= 0),
  ADD COLUMN IF NOT EXISTS total_cache_miss_tokens INTEGER NOT NULL DEFAULT 0 CHECK (total_cache_miss_tokens >= 0);

-- 3. Replace add_chat_turn_usage so optional p_cache_hit_tokens / p_cache_miss_tokens
--    accumulate atomically alongside total_input_tokens and total_output_tokens.
DROP FUNCTION IF EXISTS public.add_chat_turn_usage(UUID, UUID, INTEGER, INTEGER, INTEGER, TEXT);

CREATE OR REPLACE FUNCTION public.add_chat_turn_usage(
  p_turn_id UUID,
  p_user_id UUID,
  p_input_tokens INTEGER,
  p_output_tokens INTEGER,
  p_max_tokens INTEGER,
  p_terminal_status TEXT DEFAULT NULL,
  p_cache_hit_tokens INTEGER DEFAULT NULL,
  p_cache_miss_tokens INTEGER DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_claims_raw TEXT;
  v_jwt_role TEXT;
  v_in INTEGER := GREATEST(0, COALESCE(p_input_tokens, 0));
  v_out INTEGER := GREATEST(0, COALESCE(p_output_tokens, 0));
  v_cache_hit INTEGER := 0;
  v_cache_miss INTEGER := 0;
  v_row public.chat_turns%ROWTYPE;
BEGIN
  v_claims_raw := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('request.jwt.claims', true)), '');
  IF v_claims_raw IS NULL THEN
    RAISE EXCEPTION 'Access denied: chat turn procedures require service_role privileges.';
  END IF;

  BEGIN
    v_jwt_role := NULLIF(pg_catalog.btrim((v_claims_raw::jsonb ->> 'role')), '');
  EXCEPTION
    WHEN invalid_text_representation THEN
      v_jwt_role := NULL;
  END;

  IF v_jwt_role IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Access denied: chat turn procedures require service_role privileges.';
  END IF;

  IF p_terminal_status IS NOT NULL AND p_terminal_status NOT IN ('completed', 'budget_exceeded', 'failed') THEN
    RAISE EXCEPTION 'Invalid terminal status: %', p_terminal_status;
  END IF;

  IF p_cache_hit_tokens IS NOT NULL THEN
    v_cache_hit := LEAST(v_in, GREATEST(0, p_cache_hit_tokens));
    v_cache_miss := CASE
      WHEN p_cache_miss_tokens IS NOT NULL THEN GREATEST(0, p_cache_miss_tokens)
      ELSE GREATEST(0, v_in - v_cache_hit)
    END;
  ELSIF p_cache_miss_tokens IS NOT NULL THEN
    v_cache_miss := LEAST(v_in, GREATEST(0, p_cache_miss_tokens));
    v_cache_hit := GREATEST(0, v_in - v_cache_miss);
  ELSE
    -- When cache fields are omitted/null, fall back conservatively to all input as cache-miss.
    v_cache_hit := 0;
    v_cache_miss := v_in;
  END IF;

  UPDATE public.chat_turns AS ct
  SET
    total_input_tokens = ct.total_input_tokens + v_in,
    total_output_tokens = ct.total_output_tokens + v_out,
    total_cache_hit_tokens = ct.total_cache_hit_tokens + v_cache_hit,
    total_cache_miss_tokens = ct.total_cache_miss_tokens + v_cache_miss,
    status = CASE
      WHEN p_terminal_status IS NOT NULL THEN p_terminal_status
      WHEN (ct.total_input_tokens + v_in + ct.total_output_tokens + v_out) >= p_max_tokens THEN 'budget_exceeded'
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
    'total_cache_hit_tokens', v_row.total_cache_hit_tokens,
    'total_cache_miss_tokens', v_row.total_cache_miss_tokens,
    'status', v_row.status,
    'created_at', v_row.created_at,
    'expires_at', v_row.expires_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.add_chat_turn_usage(UUID, UUID, INTEGER, INTEGER, INTEGER, TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.add_chat_turn_usage(UUID, UUID, INTEGER, INTEGER, INTEGER, TEXT, INTEGER, INTEGER) TO service_role;
