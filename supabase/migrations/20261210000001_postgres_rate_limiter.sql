-- ============================================================================
-- MIGRATION: 20261210000001_postgres_rate_limiter
-- Purpose:
--   1. Create UNLOGGED `rate_limit_counters` table for cross-isolate rate limits
--      on Cloudflare Workers (no WAL overhead, service_role only).
--   2. Add atomic `consume_rate_limit` RPC aligned to epoch fixed windows via
--      INSERT ... ON CONFLICT DO UPDATE ... RETURNING.
-- ============================================================================

CREATE UNLOGGED TABLE IF NOT EXISTS public.rate_limit_counters (
  key TEXT NOT NULL,
  window_start TIMESTAMPTZ NOT NULL,
  window_seconds INTEGER NOT NULL CHECK (window_seconds > 0),
  count INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0),
  PRIMARY KEY (key, window_start)
);

CREATE INDEX IF NOT EXISTS idx_rate_limit_counters_window_start
  ON public.rate_limit_counters (window_start);

ALTER TABLE public.rate_limit_counters ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.rate_limit_counters FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.rate_limit_counters TO service_role;

CREATE OR REPLACE FUNCTION public.consume_rate_limit(
  p_key TEXT,
  p_window_seconds INTEGER,
  p_limit INTEGER,
  p_now TIMESTAMPTZ DEFAULT NULL
)
RETURNS TABLE (
  allowed BOOLEAN,
  remaining INTEGER,
  retry_after_seconds INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_claims_raw TEXT;
  v_claims pg_catalog.jsonb;
  v_jwt_role TEXT;
  v_legacy_role TEXT;
  v_now TIMESTAMPTZ;
  v_epoch BIGINT;
  v_window_start_epoch BIGINT;
  v_window_start TIMESTAMPTZ;
  v_retry_after INTEGER;
  v_new_count INTEGER;
BEGIN
  v_claims_raw := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('request.jwt.claims', true)), '');
  IF v_claims_raw IS NULL THEN
    RAISE EXCEPTION 'Access denied: rate limit procedures require service_role privileges.';
  END IF;

  BEGIN
    v_claims := v_claims_raw::pg_catalog.jsonb;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Access denied: rate limit procedures require service_role privileges.';
  END;

  IF pg_catalog.jsonb_typeof(v_claims) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Access denied: rate limit procedures require service_role privileges.';
  END IF;

  v_jwt_role := v_claims ->> 'role';
  IF v_jwt_role IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Access denied: rate limit procedures require service_role privileges.';
  END IF;

  v_legacy_role := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('request.jwt.claim.role', true)), '');
  IF v_legacy_role IS NOT NULL AND v_legacy_role IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Access denied: rate limit procedures require service_role privileges.';
  END IF;

  IF p_key IS NULL OR pg_catalog.btrim(p_key) = '' THEN
    RAISE EXCEPTION 'Invalid parameter: p_key must not be empty.';
  END IF;

  IF p_window_seconds IS NULL OR p_window_seconds <= 0 THEN
    RAISE EXCEPTION 'Invalid parameter: p_window_seconds must be greater than 0.';
  END IF;

  IF p_limit IS NULL OR p_limit <= 0 THEN
    RAISE EXCEPTION 'Invalid parameter: p_limit must be greater than 0.';
  END IF;

  v_now := COALESCE(p_now, pg_catalog.now());
  v_epoch := pg_catalog.floor(EXTRACT(EPOCH FROM v_now))::BIGINT;
  v_window_start_epoch := (v_epoch / p_window_seconds) * p_window_seconds;
  v_window_start := pg_catalog.to_timestamp(v_window_start_epoch);
  v_retry_after := GREATEST(1, ((v_window_start_epoch + p_window_seconds) - v_epoch)::INTEGER);

  INSERT INTO public.rate_limit_counters AS rlc (key, window_start, window_seconds, count)
  VALUES (p_key, v_window_start, p_window_seconds, 1)
  ON CONFLICT (key, window_start)
  DO UPDATE SET
    count = rlc.count + 1,
    window_seconds = EXCLUDED.window_seconds
  RETURNING rlc.count INTO v_new_count;

  allowed := (v_new_count <= p_limit);
  remaining := GREATEST(0, p_limit - LEAST(v_new_count, p_limit));
  retry_after_seconds := CASE WHEN v_new_count <= p_limit THEN 0 ELSE v_retry_after END;

  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_rate_limit(TEXT, INTEGER, INTEGER, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_rate_limit(TEXT, INTEGER, INTEGER, TIMESTAMPTZ)
  TO service_role;
