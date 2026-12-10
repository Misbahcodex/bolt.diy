-- ============================================================================
-- MIGRATION: 20261209000003_audit_client_conversation_id
-- Purpose:
--   Client chat IDs from local IndexedDB persistence are short non-UUID
--   strings (e.g. '1', '2', '3') or unsynced slugs, which cannot be stored in
--   `api_audit_logs.conversation_id` (UUID FK to `public.conversations(id)`).
--   Add a nullable TEXT column `client_conversation_id` so every audit row
--   reliably preserves the client conversation identifier without FK/UUID loss.
-- ============================================================================

ALTER TABLE public.api_audit_logs
  ADD COLUMN IF NOT EXISTS client_conversation_id TEXT;

CREATE INDEX IF NOT EXISTS idx_api_audit_logs_client_conversation
  ON public.api_audit_logs(client_conversation_id)
  WHERE client_conversation_id IS NOT NULL;

GRANT SELECT (client_conversation_id) ON public.api_audit_logs TO authenticated;
