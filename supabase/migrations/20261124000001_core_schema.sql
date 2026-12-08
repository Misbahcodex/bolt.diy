-- ==============================================================================
-- ORIX STUDIO — CORE DATABASE SCHEMA & ROW LEVEL SECURITY (RLS)
-- Migration: 20261124000001_core_schema.sql
-- Subsystems: Profiles, Credits, Ledgers, Projects, Conversations, Messages, Audit Logs
-- Target: Supabase PostgreSQL 15+
-- Version: 1.5.0 (Syntax Validation: Unqualified Special Expressions (CURRENT_USER, COALESCE,
--                 NULLIF), Fail-Closed Profile Protection, Authoritative Email Only)
-- ==============================================================================

-- Ensure pgcrypto extension is active for UUID generation
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ==============================================================================
-- 1. HELPER FUNCTIONS & TRIGGERS (UPDATED_AT & COLUMN PROTECTION)
-- ==============================================================================

-- Standard updated_at timestamp refresher (SECURITY INVOKER)
-- Hardened with empty search_path to prevent search_path hijacking
CREATE OR REPLACE FUNCTION public.update_updated_at_column()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at = pg_catalog.now();
  RETURN NEW;
END;
$$;

-- Protect critical profile columns from user tampering (prevents tier self-elevation & NULL bypass)
-- Hardened with SECURITY INVOKER, empty search_path, and fail-closed privilege verification
CREATE OR REPLACE FUNCTION public.protect_profile_system_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_jwt_role TEXT;
  v_claims_raw TEXT;
  v_is_privileged BOOLEAN := false;
BEGIN
  -- 1. Extract role from PostgREST JWT claim setting
  v_jwt_role := pg_catalog.current_setting('request.jwt.claim.role', true);

  -- 2. Fallback: Parse from request.jwt.claims JSON if claim.role GUC is not directly populated
  IF v_jwt_role IS NULL OR v_jwt_role = '' THEN
    v_claims_raw := NULLIF(pg_catalog.current_setting('request.jwt.claims', true), '');
    IF v_claims_raw IS NOT NULL THEN
      BEGIN
        v_jwt_role := v_claims_raw::JSONB ->> 'role';
      EXCEPTION WHEN OTHERS THEN
        v_jwt_role := NULL;
      END;
    END IF;
  END IF;

  -- 3. Fail-Closed Privilege Evaluation:
  -- Privileged bypass is granted IF AND ONLY IF:
  --   a) The verified JWT role is explicitly 'service_role'
  --   AND
  --   b) The active PostgreSQL role (CURRENT_USER) is 'service_role' or 'postgres' (backend execution context)
  --
  -- Under PostgREST, a request with the secret service-role key executes with:
  --   request.jwt.claim.role = 'service_role' AND CURRENT_USER = 'service_role'.
  --
  -- In all other cases (missing claim, empty claim, malformed JSON, 'authenticated', 'anon',
  -- or direct database sessions without verified service_role context), v_is_privileged remains FALSE.
  -- NEVER fall back to CURRENT_USER or SESSION_USER as default authorization.
  IF v_jwt_role = 'service_role' AND (CURRENT_USER = 'service_role' OR CURRENT_USER = 'postgres') THEN
    v_is_privileged := true;
  END IF;

  -- 4. If not verified as privileged service-role, strictly enforce profile immutability
  IF NOT v_is_privileged THEN
    -- Prevent self-elevation of subscription plan tier
    IF OLD.plan_tier IS DISTINCT FROM NEW.plan_tier THEN
      RAISE EXCEPTION 'Unauthorized: plan_tier cannot be modified by user.';
    END IF;

    -- Prevent bypassing Supabase Auth email verification flows
    IF OLD.email IS DISTINCT FROM NEW.email THEN
      RAISE EXCEPTION 'Unauthorized: email updates must be performed via Supabase Auth.';
    END IF;

    -- Prevent modifying primary key identity
    IF OLD.id IS DISTINCT FROM NEW.id THEN
      RAISE EXCEPTION 'Unauthorized: profile ID is immutable.';
    END IF;

    -- Enforce created_at timestamp immutability
    IF OLD.created_at IS DISTINCT FROM NEW.created_at THEN
      NEW.created_at = OLD.created_at;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- ==============================================================================
-- 2. USER PROFILES
-- ==============================================================================
CREATE TABLE public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  full_name TEXT,
  avatar_url TEXT,
  country TEXT, -- Geographic tracking (e.g., PK, IN, BD, US)
  plan_tier TEXT NOT NULL DEFAULT 'free' CHECK (plan_tier IN ('free', 'pro', 'enterprise')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_profiles_email ON public.profiles(email);

CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TRIGGER trg_protect_profile_system_columns
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_profile_system_columns();

-- ==============================================================================
-- 3. PROJECTS (WORKSPACES)
-- ==============================================================================
CREATE TABLE public.projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT 'Untitled Project',
  description TEXT,
  framework TEXT DEFAULT 'vite',
  storage_path TEXT, -- e.g. 'user-projects/<uid>/<pid>/latest.zip'
  current_version_id UUID,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Composite uniqueness constraint required to anchor composite FKs from conversations
  CONSTRAINT uq_projects_id_user UNIQUE (id, user_id)
);

CREATE INDEX idx_projects_user_updated ON public.projects(user_id, updated_at DESC);

CREATE TRIGGER trg_projects_updated_at
  BEFORE UPDATE ON public.projects
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ==============================================================================
-- 4. CONVERSATIONS (CHAT THREADS WITHIN PROJECTS)
-- ==============================================================================
CREATE TABLE public.conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL,
  user_id UUID NOT NULL,
  title TEXT NOT NULL DEFAULT 'New Conversation',
  prompt_id TEXT DEFAULT 'default',
  chat_mode TEXT NOT NULL DEFAULT 'build' CHECK (chat_mode IN ('discuss', 'build')),
  agent_mode BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Composite FK guarantees a conversation can NEVER reference another user's project
  CONSTRAINT fk_conversations_project_user
    FOREIGN KEY (project_id, user_id)
    REFERENCES public.projects(id, user_id)
    ON DELETE CASCADE,
  CONSTRAINT fk_conversations_profile
    FOREIGN KEY (user_id)
    REFERENCES public.profiles(id)
    ON DELETE CASCADE
);

CREATE INDEX idx_conversations_project_updated ON public.conversations(project_id, updated_at DESC);
CREATE INDEX idx_conversations_user_updated ON public.conversations(user_id, updated_at DESC);

CREATE TRIGGER trg_conversations_updated_at
  BEFORE UPDATE ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ==============================================================================
-- 5. MESSAGES (Vercel AI SDK 7 Polymorphic Message Parts)
-- ==============================================================================
CREATE TABLE public.messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  parts JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_messages_conversation_ordered ON public.messages(conversation_id, created_at ASC);

-- ==============================================================================
-- 6. CREDIT ACCOUNTS
-- ==============================================================================
-- Main credit balance per user. Balance changes are prohibited via direct client writes.
-- Uses ON DELETE RESTRICT on user_id to explicitly prevent cascading deletion of active
-- accounts holding financial ledgers.
CREATE TABLE public.credit_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID UNIQUE NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  balance NUMERIC(14, 4) NOT NULL DEFAULT 0.0000 CHECK (balance >= 0),
  reserved_balance NUMERIC(14, 4) NOT NULL DEFAULT 0.0000 CHECK (reserved_balance >= 0),
  lifetime_granted NUMERIC(14, 4) NOT NULL DEFAULT 0.0000 CHECK (lifetime_granted >= 0),
  lifetime_spent NUMERIC(14, 4) NOT NULL DEFAULT 0.0000 CHECK (lifetime_spent >= 0),
  last_refill_at TIMESTAMPTZ DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Composite uniqueness constraint required to anchor composite FKs from reservations
  CONSTRAINT uq_credit_accounts_id_user UNIQUE (id, user_id)
);

CREATE INDEX idx_credit_accounts_user ON public.credit_accounts(user_id);

CREATE TRIGGER trg_credit_accounts_updated_at
  BEFORE UPDATE ON public.credit_accounts
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ==============================================================================
-- 7. CREDIT RESERVATIONS (TWO-PHASE ALLOCATION LIFECYCLE)
-- ==============================================================================
-- Tracks pending credit reserves during active streaming to prevent race condition overspending.
CREATE TABLE public.credit_reservations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL,
  user_id UUID NOT NULL,
  amount_reserved NUMERIC(14, 4) NOT NULL CHECK (amount_reserved > 0),
  amount_settled NUMERIC(14, 4) DEFAULT 0.0000 CHECK (amount_settled >= 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'settled', 'cancelled', 'expired')),
  idempotency_key TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + INTERVAL '10 minutes'),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Composite FK guarantees reservation user_id MUST match credit_account user_id
  CONSTRAINT fk_credit_reservations_account_user
    FOREIGN KEY (account_id, user_id)
    REFERENCES public.credit_accounts(id, user_id)
    ON DELETE CASCADE,
  -- Composite uniqueness constraint required to anchor composite FKs from transactions
  CONSTRAINT uq_credit_reservations_id_account UNIQUE (id, account_id),
  -- Scope idempotency key to account to prevent cross-tenant collision attacks
  CONSTRAINT uq_credit_reservations_account_idempotency UNIQUE (account_id, idempotency_key)
);

CREATE INDEX idx_credit_reservations_user ON public.credit_reservations(user_id);
CREATE INDEX idx_credit_reservations_status_expires ON public.credit_reservations(status, expires_at) WHERE status = 'pending';

CREATE TRIGGER trg_credit_reservations_updated_at
  BEFORE UPDATE ON public.credit_reservations
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ==============================================================================
-- 8. CREDIT TRANSACTIONS (APPEND-ONLY FINANCIAL AUDIT LEDGER)
-- ==============================================================================
CREATE TABLE public.credit_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.credit_accounts(id) ON DELETE RESTRICT,
  reservation_id UUID,
  amount NUMERIC(14, 4) NOT NULL, -- Negative for deductions, positive for refills/refunds
  balance_after NUMERIC(14, 4) NOT NULL CHECK (balance_after >= 0),
  transaction_type TEXT NOT NULL CHECK (transaction_type IN ('usage', 'monthly_grant', 'purchase', 'refund', 'bonus')),
  idempotency_key TEXT NOT NULL,
  description TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Composite FK enforces that reservation must belong to the exact same account.
  -- Uses ON DELETE RESTRICT to preserve immutable financial audit records.
  CONSTRAINT fk_credit_transactions_reservation_account
    FOREIGN KEY (reservation_id, account_id)
    REFERENCES public.credit_reservations(id, account_id)
    ON DELETE RESTRICT,
  -- Scope idempotency key to account
  CONSTRAINT uq_credit_transactions_account_idempotency UNIQUE (account_id, idempotency_key)
);

CREATE INDEX idx_credit_transactions_account_created ON public.credit_transactions(account_id, created_at DESC);

-- ==============================================================================
-- 9. API AUDIT LOGS & USER OBSERVABILITY
-- ==============================================================================
CREATE TABLE public.api_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  conversation_id UUID REFERENCES public.conversations(id) ON DELETE SET NULL,
  endpoint TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt_tokens INTEGER NOT NULL DEFAULT 0 CHECK (prompt_tokens >= 0),
  completion_tokens INTEGER NOT NULL DEFAULT 0 CHECK (completion_tokens >= 0),
  total_tokens INTEGER NOT NULL DEFAULT 0 CHECK (total_tokens >= 0),
  credits_charged NUMERIC(14, 4) NOT NULL DEFAULT 0.0000 CHECK (credits_charged >= 0),
  duration_ms INTEGER CHECK (duration_ms >= 0),
  status_code INTEGER NOT NULL DEFAULT 200,
  error_code TEXT, -- User-facing safe error classification (e.g. 'RATE_LIMIT', 'CONTEXT_LENGTH')
  internal_error_details TEXT, -- Server-only diagnostics (stack traces, provider internals)
  ip_address TEXT, -- Server-only client diagnostic
  user_agent TEXT, -- Server-only client diagnostic
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_api_audit_logs_user_created ON public.api_audit_logs(user_id, created_at DESC);
CREATE INDEX idx_api_audit_logs_conversation ON public.api_audit_logs(conversation_id);

-- Secure User View: Excludes internal error details and sensitive client infrastructure metadata
CREATE OR REPLACE VIEW public.user_api_logs AS
  SELECT
    id,
    conversation_id,
    endpoint,
    provider,
    model,
    prompt_tokens,
    completion_tokens,
    total_tokens,
    credits_charged,
    duration_ms,
    status_code,
    error_code,
    created_at
  FROM public.api_audit_logs
  WHERE auth.uid() = user_id;

ALTER VIEW public.user_api_logs SET (security_invoker = true);

-- ==============================================================================
-- 10. AUTH PROVISIONING TRIGGER (AUTOMATIC PROFILE & CREDIT ALLOCATION)
-- ==============================================================================
-- Hardened with empty search_path, authoritative email enforcement, and qualified catalog references
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_default_country TEXT;
  v_default_name TEXT;
  c_initial_credit_grant CONSTANT NUMERIC(14, 4) := 100.0000;
BEGIN
  -- Strict validation: Only authoritative email from auth.users is accepted.
  -- Client-supplied raw_user_meta_data->>'email' is untrusted and strictly ignored.
  IF new.email IS NULL OR new.email = '' THEN
    RAISE EXCEPTION 'Registration rejected: An authoritative email address is required for ORIX Studio accounts.';
  END IF;

  v_default_country := COALESCE(new.raw_user_meta_data->>'country', 'PK');
  v_default_name := COALESCE(
    new.raw_user_meta_data->>'full_name',
    new.raw_user_meta_data->>'name',
    pg_catalog.split_part(new.email, '@', 1)
  );

  -- 1. Create public profile with authoritative email
  INSERT INTO public.profiles (id, email, full_name, avatar_url, country, plan_tier)
  VALUES (
    new.id,
    new.email,
    v_default_name,
    COALESCE(new.raw_user_meta_data->>'avatar_url', '/avatars/default-avatar.svg'),
    v_default_country,
    'free'
  );

  -- 2. Provision initial credit account (balance initialized to initial grant)
  INSERT INTO public.credit_accounts (user_id, balance, lifetime_granted)
  VALUES (new.id, c_initial_credit_grant, c_initial_credit_grant);

  -- 3. Record welcoming bonus in credit transaction ledger for complete financial reconciliation
  INSERT INTO public.credit_transactions (
    account_id, amount, balance_after, transaction_type, idempotency_key, description
  )
  SELECT id, c_initial_credit_grant, c_initial_credit_grant, 'bonus', 'welcome_bonus_' || new.id::TEXT, 'Initial Free Starting Credits'
  FROM public.credit_accounts
  WHERE user_id = new.id;

  RETURN new;
END;
$$;

-- Trigger firing immediately upon successful user registration in auth.users
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- ==============================================================================
-- 11. ROW LEVEL SECURITY (RLS) POLICIES
-- ==============================================================================

-- Enable RLS on all 8 tables
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.api_audit_logs ENABLE ROW LEVEL SECURITY;

-- ------------------------------------------------------------------------------
-- 11.1 Profiles Policies
-- ------------------------------------------------------------------------------
CREATE POLICY "profiles_select_own" ON public.profiles
  FOR SELECT TO authenticated
  USING (auth.uid() = id);

CREATE POLICY "profiles_update_own" ON public.profiles
  FOR UPDATE TO authenticated
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

-- ------------------------------------------------------------------------------
-- 11.2 Projects Policies (Full Tenant Isolation)
-- ------------------------------------------------------------------------------
CREATE POLICY "projects_select_own" ON public.projects
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

CREATE POLICY "projects_insert_own" ON public.projects
  FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "projects_update_own" ON public.projects
  FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "projects_delete_own" ON public.projects
  FOR DELETE TO authenticated
  USING (auth.uid() = user_id);

-- ------------------------------------------------------------------------------
-- 11.3 Conversations Policies (Enforces Project Ownership on INSERT & UPDATE)
-- ------------------------------------------------------------------------------
CREATE POLICY "conversations_select_own" ON public.conversations
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

CREATE POLICY "conversations_insert_own" ON public.conversations
  FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = user_id AND
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = project_id AND p.user_id = auth.uid()
    )
  );

CREATE POLICY "conversations_update_own" ON public.conversations
  FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (
    auth.uid() = user_id AND
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = project_id AND p.user_id = auth.uid()
    )
  );

CREATE POLICY "conversations_delete_own" ON public.conversations
  FOR DELETE TO authenticated
  USING (auth.uid() = user_id);

-- ------------------------------------------------------------------------------
-- 11.4 Messages Policies (Strict Role Enforcement & Conversation Ownership)
-- ------------------------------------------------------------------------------
-- Authenticated users can view all messages in conversations they own
CREATE POLICY "messages_select_own" ON public.messages
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = messages.conversation_id AND c.user_id = auth.uid()
    )
  );

-- Authenticated users can INSERT messages ONLY with role = 'user'
CREATE POLICY "messages_insert_own" ON public.messages
  FOR INSERT TO authenticated
  WITH CHECK (
    role = 'user' AND
    EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = messages.conversation_id AND c.user_id = auth.uid()
    )
  );

-- Authenticated users can UPDATE messages ONLY with role = 'user' (cannot forge assistant/system messages)
CREATE POLICY "messages_update_own" ON public.messages
  FOR UPDATE TO authenticated
  USING (
    role = 'user' AND
    EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = messages.conversation_id AND c.user_id = auth.uid()
    )
  )
  WITH CHECK (
    role = 'user' AND
    EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = messages.conversation_id AND c.user_id = auth.uid()
    )
  );

-- Authenticated users can delete messages within conversations they own
CREATE POLICY "messages_delete_own" ON public.messages
  FOR DELETE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = messages.conversation_id AND c.user_id = auth.uid()
    )
  );

-- ------------------------------------------------------------------------------
-- 11.5 Credit Accounts Policies (Strictly Read-Only for Users)
-- ------------------------------------------------------------------------------
CREATE POLICY "credit_accounts_select_own" ON public.credit_accounts
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

-- ------------------------------------------------------------------------------
-- 11.6 Credit Reservations Policies (Read-Only for Users)
-- ------------------------------------------------------------------------------
CREATE POLICY "credit_reservations_select_own" ON public.credit_reservations
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

-- ------------------------------------------------------------------------------
-- 11.7 Credit Transactions Policies (Read-Only for Users)
-- ------------------------------------------------------------------------------
CREATE POLICY "credit_transactions_select_own" ON public.credit_transactions
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.credit_accounts a
      WHERE a.id = credit_transactions.account_id AND a.user_id = auth.uid()
    )
  );

-- ------------------------------------------------------------------------------
-- 11.8 API Audit Logs Policies (Restricted to Sanitized View)
-- ------------------------------------------------------------------------------
-- Direct queries to api_audit_logs are filtered by user_id
CREATE POLICY "api_audit_logs_select_own" ON public.api_audit_logs
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

-- ==============================================================================
-- 12. PERMISSION LOCKDOWN (PRIVILEGE HARDENING & LEAST PRIVILEGE)
-- ==============================================================================

-- Revoke all default public permissions from the 'anon' role
REVOKE ALL ON public.profiles FROM anon;
REVOKE ALL ON public.projects FROM anon;
REVOKE ALL ON public.conversations FROM anon;
REVOKE ALL ON public.messages FROM anon;
REVOKE ALL ON public.credit_accounts FROM anon;
REVOKE ALL ON public.credit_reservations FROM anon;
REVOKE ALL ON public.credit_transactions FROM anon;
REVOKE ALL ON public.api_audit_logs FROM anon;
REVOKE ALL ON public.user_api_logs FROM anon;

-- Revoke all public / default permissions on api_audit_logs
REVOKE ALL ON public.api_audit_logs FROM PUBLIC, anon, authenticated;

-- Grant selective table access to 'authenticated' (further constrained by RLS)
GRANT SELECT, UPDATE ON public.profiles TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.projects TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.conversations TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.messages TO authenticated;
GRANT SELECT ON public.credit_accounts TO authenticated;
GRANT SELECT ON public.credit_reservations TO authenticated;
GRANT SELECT ON public.credit_transactions TO authenticated;

-- Grant column-level SELECT on api_audit_logs for safe columns ONLY.
-- user_id is granted to evaluate security_invoker view WHERE clauses and RLS policies.
-- Private fields (internal_error_details, ip_address, user_agent) are strictly excluded.
GRANT SELECT (
  id,
  conversation_id,
  user_id,
  endpoint,
  provider,
  model,
  prompt_tokens,
  completion_tokens,
  total_tokens,
  credits_charged,
  duration_ms,
  status_code,
  error_code,
  created_at
) ON public.api_audit_logs TO authenticated;

-- Grant SELECT on the sanitized user_api_logs view to authenticated
GRANT SELECT ON public.user_api_logs TO authenticated;

-- Grant full operational privileges exclusively to 'service_role' (server backend)
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;

-- Function Execution Privileges:
-- In PostgreSQL, trigger execution does NOT require the invoking user to hold EXECUTE on
-- the trigger function; permissions are validated when CREATE TRIGGER is executed by the table owner.
-- Revoking EXECUTE from PUBLIC, anon, and authenticated prevents unauthorized direct RPC invocation
-- while permitting normal automated firing during table DML.
REVOKE EXECUTE ON FUNCTION public.update_updated_at_column() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.protect_profile_system_columns() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.update_updated_at_column() TO service_role;
GRANT EXECUTE ON FUNCTION public.protect_profile_system_columns() TO service_role;
GRANT EXECUTE ON FUNCTION public.handle_new_user() TO service_role;
