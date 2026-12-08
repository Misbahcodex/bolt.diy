-- ==============================================================================
-- ORIX STUDIO — PRE-PRODUCTION DESTRUCTIVE TEARDOWN SCRIPT
-- Migration: 20261124000001_revert_core_schema.sql
-- Target: Supabase PostgreSQL 15+
--
-- ⚠️ WARNING: DESTRUCTIVE OPERATION — NOT FOR PRODUCTION USE
-- This script permanently drops all core application tables, views, triggers, and
-- functions using CASCADE. All user profiles, workspaces, conversation message
-- histories, and financial credit ledger records will be permanently and
-- IRREVERSIBLY DESTROYED.
--
-- This script is intended STRICTLY for local development environment resets,
-- test harness cleanup, and pre-production migration development.
-- It is NOT a zero-downtime rollback script.
-- ==============================================================================

-- Drop Triggers on auth.users
DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;

-- Drop Views
DROP VIEW IF EXISTS public.user_api_logs CASCADE;

-- Drop Tables in reverse dependency order
DROP TABLE IF EXISTS public.api_audit_logs CASCADE;
DROP TABLE IF EXISTS public.credit_transactions CASCADE;
DROP TABLE IF EXISTS public.credit_reservations CASCADE;
DROP TABLE IF EXISTS public.credit_accounts CASCADE;
DROP TABLE IF EXISTS public.messages CASCADE;
DROP TABLE IF EXISTS public.conversations CASCADE;
DROP TABLE IF EXISTS public.projects CASCADE;
DROP TABLE IF EXISTS public.profiles CASCADE;

-- Drop Functions
DROP FUNCTION IF EXISTS public.handle_new_user() CASCADE;
DROP FUNCTION IF EXISTS public.protect_profile_system_columns() CASCADE;
DROP FUNCTION IF EXISTS public.update_updated_at_column() CASCADE;
