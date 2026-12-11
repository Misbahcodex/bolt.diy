-- ============================================================================
-- MIGRATION: 20261210000002_sweep_all_maintenance
-- Purpose:
--   Add global `sweep_all_maintenance` service-role procedure called by the
--   Cloudflare Workers scheduled cron (every 15 minutes):
--     (a) Expires pending credit_reservations past expires_at + grace across
--         up to p_max_accounts accounts using `_sweep_expired_credit_reservations_locked`.
--     (b) Deletes stale `rate_limit_counters` rows older than 2 hours.
--     (c) Deletes expired `chat_turns` rows older than 30 days.
--   Protected with transaction advisory locking and row-level SKIP LOCKED so
--   concurrent runs are safe and never double-count.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.sweep_all_maintenance(
  p_grace_interval INTERVAL DEFAULT INTERVAL '60 seconds',
  p_max_accounts INTEGER DEFAULT 500,
  p_rate_limit_retention INTERVAL DEFAULT INTERVAL '2 hours',
  p_chat_turns_retention INTERVAL DEFAULT INTERVAL '30 days'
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
  v_acc RECORD;
  v_locked_account_id UUID;
  v_swept RECORD;
  v_account_limit INTEGER;
  v_total_expired INTEGER := 0;
  v_accounts_swept INTEGER := 0;
  v_total_refunded NUMERIC(14, 4) := 0.0000;
  v_rate_deleted INTEGER := 0;
  v_turns_deleted INTEGER := 0;
BEGIN
  v_claims_raw := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('request.jwt.claims', true)), '');
  IF v_claims_raw IS NULL THEN
    RAISE EXCEPTION 'Access denied: maintenance procedures require service_role privileges.';
  END IF;

  BEGIN
    v_claims := v_claims_raw::pg_catalog.jsonb;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Access denied: maintenance procedures require service_role privileges.';
  END;

  IF pg_catalog.jsonb_typeof(v_claims) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Access denied: maintenance procedures require service_role privileges.';
  END IF;

  v_jwt_role := v_claims ->> 'role';
  IF v_jwt_role IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Access denied: maintenance procedures require service_role privileges.';
  END IF;

  v_legacy_role := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('request.jwt.claim.role', true)), '');
  IF v_legacy_role IS NOT NULL AND v_legacy_role IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Access denied: maintenance procedures require service_role privileges.';
  END IF;

  IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext('orix_sweep_all_maintenance')) THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'skipped_locked',
      'reservations_expired', 0,
      'accounts_swept', 0,
      'amount_refunded', 0.0000,
      'rate_limit_counters_deleted', 0,
      'chat_turns_deleted', 0
    );
  END IF;

  v_account_limit := COALESCE(p_max_accounts, 500);
  IF v_account_limit <= 0 THEN
    v_account_limit := 500;
  END IF;

  FOR v_acc IN
    SELECT DISTINCT cr.account_id
    FROM public.credit_reservations cr
    WHERE cr.status = 'pending'
      AND (cr.expires_at + COALESCE(p_grace_interval, INTERVAL '60 seconds')) <= pg_catalog.now()
    ORDER BY cr.account_id ASC
    LIMIT v_account_limit
  LOOP
    SELECT ca.id
    INTO v_locked_account_id
    FROM public.credit_accounts ca
    WHERE ca.id = v_acc.account_id
    FOR UPDATE SKIP LOCKED;

    IF FOUND THEN
      SELECT swept_count, amount_refunded
      INTO v_swept
      FROM public._sweep_expired_credit_reservations_locked(v_locked_account_id, p_grace_interval);

      IF COALESCE(v_swept.swept_count, 0) > 0 THEN
        v_accounts_swept := v_accounts_swept + 1;
        v_total_expired := v_total_expired + v_swept.swept_count;
        v_total_refunded := v_total_refunded + COALESCE(v_swept.amount_refunded, 0.0000);
      END IF;
    END IF;
  END LOOP;

  DELETE FROM public.rate_limit_counters
  WHERE window_start < (pg_catalog.now() - COALESCE(p_rate_limit_retention, INTERVAL '2 hours'));
  GET DIAGNOSTICS v_rate_deleted = ROW_COUNT;

  DELETE FROM public.chat_turns
  WHERE created_at < (pg_catalog.now() - COALESCE(p_chat_turns_retention, INTERVAL '30 days'));
  GET DIAGNOSTICS v_turns_deleted = ROW_COUNT;

  RETURN pg_catalog.jsonb_build_object(
    'status', 'ok',
    'reservations_expired', v_total_expired,
    'accounts_swept', v_accounts_swept,
    'amount_refunded', v_total_refunded,
    'rate_limit_counters_deleted', v_rate_deleted,
    'chat_turns_deleted', v_turns_deleted
  );
END;
$$;

REVOKE ALL ON FUNCTION public.sweep_all_maintenance(INTERVAL, INTEGER, INTERVAL, INTERVAL)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sweep_all_maintenance(INTERVAL, INTEGER, INTERVAL, INTERVAL)
  TO service_role;
