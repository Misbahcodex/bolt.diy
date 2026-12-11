-- ==============================================================================
-- ORIX STUDIO — ATOMIC PROJECT SYNC & UNIQUE CHAT INDEXES
-- Migration: 20261211000001_atomic_project_sync.sql
-- Subsystem: Cloud Persistence (Claims 2 & 3)
-- Target: Supabase PostgreSQL 15+
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. NON-DESTRUCTIVE DEDUPLICATION OF EXISTING PROJECT METADATA KEYS
-- ------------------------------------------------------------------------------
-- Strips duplicate 'localId' and 'urlId' keys from older project rows sharing
-- (user_id, metadata->>'localId') or (user_id, metadata->>'urlId'), keeping the
-- newest row by (updated_at DESC, id DESC). NEVER deletes rows because deleting
-- a project cascades to conversations and messages.
--
-- Note: Both rankings are computed in a single UPDATE statement against the
-- pre-update updated_at values so trg_projects_updated_at cannot flip which row
-- wins between 'localId' and 'urlId'.
CREATE OR REPLACE FUNCTION public.dedupe_project_metadata_keys()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_updated INTEGER := 0;
BEGIN
  WITH ranked AS (
    SELECT
      id,
      CASE
        WHEN metadata ? 'localId' THEN
          ROW_NUMBER() OVER (
            PARTITION BY user_id, (metadata ? 'localId'), (metadata->>'localId')
            ORDER BY updated_at DESC, id DESC
          )
        ELSE 1
      END AS local_rn,
      CASE
        WHEN metadata ? 'urlId' THEN
          ROW_NUMBER() OVER (
            PARTITION BY user_id, (metadata ? 'urlId'), (metadata->>'urlId')
            ORDER BY updated_at DESC, id DESC
          )
        ELSE 1
      END AS url_rn
    FROM public.projects
    WHERE metadata ? 'localId' OR metadata ? 'urlId'
  )
  UPDATE public.projects AS p
  SET metadata = CASE
    WHEN r.local_rn > 1 AND r.url_rn > 1 THEN (p.metadata - 'localId') - 'urlId'
    WHEN r.local_rn > 1 THEN p.metadata - 'localId'
    WHEN r.url_rn > 1 THEN p.metadata - 'urlId'
    ELSE p.metadata
  END
  FROM ranked AS r
  WHERE p.id = r.id
    AND (r.local_rn > 1 OR r.url_rn > 1);

  GET DIAGNOSTICS v_updated = ROW_COUNT;

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.dedupe_project_metadata_keys() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dedupe_project_metadata_keys() TO service_role;

-- Documented verification helper that runs the exact same ROW_NUMBER() + key-stripping
-- deduplication rules against an arbitrary JSONB array of project-shaped objects so
-- real-Postgres tests can prove non-destructive key stripping after the unique indexes exist.
CREATE OR REPLACE FUNCTION public.dedupe_project_metadata_sample(p_rows JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_result JSONB := '[]'::jsonb;
BEGIN
  IF p_rows IS NULL OR pg_catalog.jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'p_rows must be a JSON array' USING ERRCODE = '22023';
  END IF;

  WITH raw_rows AS (
    SELECT
      elem.id,
      elem.user_id,
      elem.updated_at,
      coalesce(elem.metadata, '{}'::jsonb) AS metadata
    FROM pg_catalog.jsonb_to_recordset(p_rows) AS elem(
      id UUID,
      user_id UUID,
      updated_at TIMESTAMPTZ,
      metadata JSONB
    )
  ),
  ranked AS (
    SELECT
      id,
      user_id,
      updated_at,
      metadata,
      CASE
        WHEN metadata ? 'localId' THEN
          ROW_NUMBER() OVER (
            PARTITION BY user_id, (metadata ? 'localId'), (metadata->>'localId')
            ORDER BY updated_at DESC, id DESC
          )
        ELSE 1
      END AS local_rn,
      CASE
        WHEN metadata ? 'urlId' THEN
          ROW_NUMBER() OVER (
            PARTITION BY user_id, (metadata ? 'urlId'), (metadata->>'urlId')
            ORDER BY updated_at DESC, id DESC
          )
        ELSE 1
      END AS url_rn
    FROM raw_rows
  ),
  deduped AS (
    SELECT
      id,
      user_id,
      updated_at,
      CASE
        WHEN local_rn > 1 AND url_rn > 1 THEN (metadata - 'localId') - 'urlId'
        WHEN local_rn > 1 THEN metadata - 'localId'
        WHEN url_rn > 1 THEN metadata - 'urlId'
        ELSE metadata
      END AS metadata
    FROM ranked
  )
  SELECT coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', id,
        'user_id', user_id,
        'updated_at', updated_at,
        'metadata', metadata
      )
      ORDER BY updated_at DESC, id DESC
    ),
    '[]'::jsonb
  )
  INTO v_result
  FROM deduped;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.dedupe_project_metadata_sample(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dedupe_project_metadata_sample(JSONB) TO service_role;

SELECT public.dedupe_project_metadata_keys();

-- ------------------------------------------------------------------------------
-- 2. PARTIAL UNIQUE INDEXES FOR (user_id, localId) AND (user_id, urlId)
-- ------------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS uq_projects_user_local_id
  ON public.projects (user_id, (metadata->>'localId'))
  WHERE metadata ? 'localId';

CREATE UNIQUE INDEX IF NOT EXISTS uq_projects_user_url_id
  ON public.projects (user_id, (metadata->>'urlId'))
  WHERE metadata ? 'urlId';

-- ------------------------------------------------------------------------------
-- 3. ATOMIC CONVERSATION MESSAGE REPLACEMENT RPC
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.replace_conversation_messages(
  p_user_id UUID,
  p_conversation_id UUID,
  p_messages JSONB
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_conv_user_id UUID;
  v_count INTEGER := 0;
  v_inserted INTEGER := 0;
BEGIN
  IF p_user_id IS NULL OR p_conversation_id IS NULL THEN
    RAISE EXCEPTION 'p_user_id and p_conversation_id are required' USING ERRCODE = '22023';
  END IF;

  IF p_messages IS NULL OR pg_catalog.jsonb_typeof(p_messages) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'p_messages must be a JSON array' USING ERRCODE = '22023';
  END IF;

  v_count := pg_catalog.jsonb_array_length(p_messages);

  IF v_count > 10000 THEN
    RAISE EXCEPTION 'p_messages exceeds maximum of 10000 elements (% received)', v_count USING ERRCODE = '22023';
  END IF;

  SELECT c.user_id
  INTO v_conv_user_id
  FROM public.conversations AS c
  WHERE c.id = p_conversation_id
  FOR UPDATE;

  IF NOT FOUND OR v_conv_user_id IS DISTINCT FROM p_user_id THEN
    RAISE EXCEPTION 'Conversation not found or access denied' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.messages
  WHERE conversation_id = p_conversation_id;

  IF v_count > 0 THEN
    INSERT INTO public.messages (conversation_id, role, parts, created_at)
    SELECT
      p_conversation_id,
      elem.role,
      elem.parts,
      coalesce(elem.created_at, pg_catalog.clock_timestamp())
    FROM pg_catalog.jsonb_to_recordset(p_messages) AS elem(
      role TEXT,
      parts JSONB,
      created_at TIMESTAMPTZ
    );

    GET DIAGNOSTICS v_inserted = ROW_COUNT;
  END IF;

  RETURN v_inserted;
END;
$$;

REVOKE ALL ON FUNCTION public.replace_conversation_messages(UUID, UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.replace_conversation_messages(UUID, UUID, JSONB) TO service_role;
