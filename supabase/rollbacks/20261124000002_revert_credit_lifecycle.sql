-- ==============================================================================
-- ORIX STUDIO — ROLLBACK MIGRATION: CREDIT PROCEDURES
-- Migration: 20261124000002_revert_credit_lifecycle.sql
-- Subsystem: Two-Phase Credit Engine Rollback
-- Target: Supabase PostgreSQL 15+
-- Version: 1.0.0
--
-- ⚠️ OPERATIONAL WARNING:
-- This rollback script drops the stored procedures:
--   - public.reserve_credits(...)
--   - public.settle_credit_reservation(...)
--   - public.cancel_credit_reservation(...)
--
-- Running this script prevents all backend services from initiating or settling
-- credit reservations.
--
-- NOTE: Dropping these procedures DOES NOT alter, delete, or revert existing
-- ledger entries, credit balances, or reservation records in public.credit_accounts,
-- public.credit_reservations, or public.credit_transactions.
-- ==============================================================================

-- 1. Drop Stored Procedures in reverse dependency order
DROP FUNCTION IF EXISTS public.cancel_credit_reservation(UUID, UUID, TEXT) CASCADE;
DROP FUNCTION IF EXISTS public.settle_credit_reservation(UUID, NUMERIC, UUID) CASCADE;
DROP FUNCTION IF EXISTS public.reserve_credits(UUID, UUID, NUMERIC, TEXT, TEXT, TEXT, INTERVAL) CASCADE;
