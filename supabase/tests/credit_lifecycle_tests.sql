-- ==============================================================================
-- -- ORIX STUDIO — AUTOMATED TEST SUITE: CREDIT LIFECYCLE PROCEDURES
-- Test Script: supabase/tests/credit_lifecycle_tests.sql
-- Subsystem: Two-Phase Credit Engine Verification
-- Target: Supabase PostgreSQL 15+ / 17+
-- Version: 1.3.0 (PG 17 request.jwt.claims Authorization, Metadata & Lifecycle Suite)
--
-- Execution:
--   psql -h <host> -U postgres -d postgres -f supabase/tests/credit_lifecycle_tests.sql
--
-- This script runs a complete verification of all lifecycle, JWT claim edge-case,
-- function security metadata, and privilege scenarios within an isolated transaction,
-- guaranteeing zero residue.
-- ==============================================================================

BEGIN;

-- Create temporary test harness and fixtures
DO $$
DECLARE
  v_test_user_a UUID := gen_random_uuid();
  v_test_user_b UUID := gen_random_uuid();
  v_account_a UUID;
  v_account_b UUID;
  v_res_id UUID;
  v_res_partial_id UUID;
  v_res_exceed_id UUID;
  v_res_cancel_id UUID;
  v_res_expired_id UUID;
  v_status TEXT;
  v_result JSONB;
  v_balance NUMERIC(14, 4);
  v_reserved NUMERIC(14, 4);
  v_spent NUMERIC(14, 4);
  v_balance_before NUMERIC(14, 4);
  v_ledger_sum NUMERIC(14, 4);
  v_error_caught BOOLEAN;
  v_refund_tx RECORD;
  v_claim_case TEXT;
  v_claim_cases TEXT[] := ARRAY[
    '',
    '   ',
    '{malformed-json',
    '["service_role"]',
    'null',
    '"service_role"',
    '{"role":"authenticated","sub":"00000000-0000-0000-0000-000000000000"}',
    '{"role":"anon"}',
    '{}',
    '{"role":null}',
    '{"role":""}',
    '{"role":"admin"}'
  ];
  v_fn_meta RECORD;
BEGIN
  RAISE NOTICE '==================================================================';
  RAISE NOTICE 'ORIX STUDIO: EXECUTING S1-03 CREDIT LIFECYCLE TEST SUITE (v1.3.0)';
  RAISE NOTICE '==================================================================';

  -- Simulate Supabase PG 17 PostgREST service_role context (request.jwt.claims populated, claim.role empty)
  PERFORM pg_catalog.set_config('request.jwt.claims', '{"iss":"supabase","role":"service_role"}', true);
  PERFORM pg_catalog.set_config('request.jwt.claim.role', '', true);

  -- ----------------------------------------------------------------------------
  -- FIXTURE SETUP
  -- ----------------------------------------------------------------------------
  -- Insert into auth.users (which automatically triggers handle_new_user())
  INSERT INTO auth.users (id, email)
  VALUES
    (v_test_user_a, 'tester_a@orix.dev'),
    (v_test_user_b, 'tester_b@orix.dev');

  -- Fetch auto-provisioned accounts
  SELECT id INTO v_account_a FROM public.credit_accounts WHERE user_id = v_test_user_a;
  SELECT id INTO v_account_b FROM public.credit_accounts WHERE user_id = v_test_user_b;

  -- Adjust User B balance to 50.0000 for test scenarios
  UPDATE public.credit_accounts SET balance = 50.0000, lifetime_granted = 50.0000 WHERE id = v_account_b;
  UPDATE public.credit_transactions SET amount = 50.0000, balance_after = 50.0000 WHERE account_id = v_account_b;

  RAISE NOTICE '[SETUP] Fixtures initialized. Account A: %, Account B: %', v_account_a, v_account_b;

  -- ----------------------------------------------------------------------------
  -- TEST 1: Successful reservation
  -- ----------------------------------------------------------------------------
  v_result := public.reserve_credits(v_account_a, v_test_user_a, 25.0000, 'req_key_1', 'anthropic', 'claude-3-5-sonnet');
  v_res_id := (v_result->>'reservation_id')::UUID;

  IF (v_result->>'status') != 'success' OR (v_result->>'available_balance')::NUMERIC != 75.0000 OR (v_result->>'reserved_balance')::NUMERIC != 25.0000 THEN
    RAISE EXCEPTION 'TEST 1 FAILED: Unexpected return payload: %', v_result;
  END IF;

  SELECT balance, reserved_balance INTO v_balance, v_reserved FROM public.credit_accounts WHERE id = v_account_a;
  IF v_balance != 75.0000 OR v_reserved != 25.0000 THEN
    RAISE EXCEPTION 'TEST 1 FAILED: Account balance mismatch (bal=%, res=%)', v_balance, v_reserved;
  END IF;
  RAISE NOTICE 'PASS: Test 1 (Successful reservation)';

  -- ----------------------------------------------------------------------------
  -- TEST 2: Insufficient balance
  -- ----------------------------------------------------------------------------
  v_error_caught := FALSE;
  BEGIN
    PERFORM public.reserve_credits(v_account_a, v_test_user_a, 150.0000, 'req_key_insufficient', 'anthropic', 'claude-3-5-sonnet');
  EXCEPTION WHEN OTHERS THEN
    v_error_caught := TRUE;
  END;

  IF NOT v_error_caught THEN
    RAISE EXCEPTION 'TEST 2 FAILED: Insufficient balance did not raise exception.';
  END IF;
  RAISE NOTICE 'PASS: Test 2 (Insufficient balance)';

  -- ----------------------------------------------------------------------------
  -- TEST 3: Zero / negative amounts
  -- ----------------------------------------------------------------------------
  v_error_caught := FALSE;
  BEGIN
    PERFORM public.reserve_credits(v_account_a, v_test_user_a, 0.0000, 'req_key_zero', 'anthropic', 'claude-3-5-sonnet');
  EXCEPTION WHEN OTHERS THEN
    v_error_caught := TRUE;
  END;

  IF NOT v_error_caught THEN
    RAISE EXCEPTION 'TEST 3 FAILED: Zero amount did not raise exception.';
  END IF;

  v_error_caught := FALSE;
  BEGIN
    PERFORM public.reserve_credits(v_account_a, v_test_user_a, -10.0000, 'req_key_negative', 'anthropic', 'claude-3-5-sonnet');
  EXCEPTION WHEN OTHERS THEN
    v_error_caught := TRUE;
  END;

  IF NOT v_error_caught THEN
    RAISE EXCEPTION 'TEST 3 FAILED: Negative amount did not raise exception.';
  END IF;
  RAISE NOTICE 'PASS: Test 3 (Zero / negative amounts)';

  -- ----------------------------------------------------------------------------
  -- TEST 4: Duplicate reservation (same parameters)
  -- ----------------------------------------------------------------------------
  v_result := public.reserve_credits(v_account_a, v_test_user_a, 25.0000, 'req_key_1', 'anthropic', 'claude-3-5-sonnet');
  IF (v_result->>'status') != 'already_reserved' OR (v_result->>'reservation_id')::UUID != v_res_id THEN
    RAISE EXCEPTION 'TEST 4 FAILED: Idempotent reservation failed to match: %', v_result;
  END IF;

  SELECT balance, reserved_balance INTO v_balance, v_reserved FROM public.credit_accounts WHERE id = v_account_a;
  IF v_balance != 75.0000 OR v_reserved != 25.0000 THEN
    RAISE EXCEPTION 'TEST 4 FAILED: Balance corrupted on idempotent duplicate.';
  END IF;
  RAISE NOTICE 'PASS: Test 4 (Duplicate reservation with same parameters)';

  -- ----------------------------------------------------------------------------
  -- TEST 5: Duplicate reservation (different parameters / collision)
  -- ----------------------------------------------------------------------------
  v_error_caught := FALSE;
  BEGIN
    PERFORM public.reserve_credits(v_account_a, v_test_user_a, 50.0000, 'req_key_1', 'openai', 'gpt-4o');
  EXCEPTION WHEN OTHERS THEN
    v_error_caught := TRUE;
  END;

  IF NOT v_error_caught THEN
    RAISE EXCEPTION 'TEST 5 FAILED: Duplicate key with conflicting parameters did not raise exception.';
  END IF;
  RAISE NOTICE 'PASS: Test 5 (Duplicate reservation with conflicting parameters)';

  -- ----------------------------------------------------------------------------
  -- TEST 6: Sequential reservation serialization under account lock
  -- Note: True multi-session concurrency testing requires an external test runner.
  -- ----------------------------------------------------------------------------
  v_result := public.reserve_credits(v_account_a, v_test_user_a, 15.0000, 'req_key_concurrent_1', 'anthropic', 'claude-3-5-sonnet');
  v_result := public.reserve_credits(v_account_a, v_test_user_a, 10.0000, 'req_key_concurrent_2', 'anthropic', 'claude-3-5-sonnet');
  SELECT balance, reserved_balance INTO v_balance, v_reserved FROM public.credit_accounts WHERE id = v_account_a;
  IF v_balance != 50.0000 OR v_reserved != 50.0000 THEN
    RAISE EXCEPTION 'TEST 6 FAILED: Sequential deductions failed balance check (bal=%, res=%)', v_balance, v_reserved;
  END IF;
  RAISE NOTICE 'PASS: Test 6 (Sequential reservation serialization under account lock)';

  -- ----------------------------------------------------------------------------
  -- TEST 7: Full settlement (100% usage)
  -- ----------------------------------------------------------------------------
  v_result := public.settle_credit_reservation(v_res_id, 25.0000, v_test_user_a);
  IF (v_result->>'status') != 'success' OR (v_result->>'amount_refunded')::NUMERIC != 0.0000 THEN
    RAISE EXCEPTION 'TEST 7 FAILED: Settlement payload invalid: %', v_result;
  END IF;

  SELECT balance, reserved_balance, lifetime_spent INTO v_balance, v_reserved, v_spent FROM public.credit_accounts WHERE id = v_account_a;
  IF v_balance != 50.0000 OR v_reserved != 25.0000 OR v_spent != 25.0000 THEN
    RAISE EXCEPTION 'TEST 7 FAILED: Account balances incorrect after full settlement (bal=%, res=%, spent=%)', v_balance, v_reserved, v_spent;
  END IF;
  RAISE NOTICE 'PASS: Test 7 (Full settlement 100 percent usage)';

  -- ----------------------------------------------------------------------------
  -- TEST 8: Partial settlement with refund
  -- ----------------------------------------------------------------------------
  -- Current state: bal=50, res=25. Reserve 30 credits
  v_result := public.reserve_credits(v_account_a, v_test_user_a, 30.0000, 'req_key_partial', 'anthropic', 'claude-3-5-sonnet');
  v_res_partial_id := (v_result->>'reservation_id')::UUID;
  -- Now bal=20, res=55. Settle with 10 actual usage (20 refund)
  v_result := public.settle_credit_reservation(v_res_partial_id, 10.0000, v_test_user_a);

  IF (v_result->>'status') != 'success' OR (v_result->>'amount_refunded')::NUMERIC != 20.0000 THEN
    RAISE EXCEPTION 'TEST 8 FAILED: Partial settlement refund mismatch: %', v_result;
  END IF;

  SELECT balance, reserved_balance, lifetime_spent INTO v_balance, v_reserved, v_spent FROM public.credit_accounts WHERE id = v_account_a;
  IF v_balance != 40.0000 OR v_reserved != 25.0000 OR v_spent != 35.0000 THEN
    RAISE EXCEPTION 'TEST 8 FAILED: Balances incorrect after partial refund (bal=%, res=%, spent=%)', v_balance, v_reserved, v_spent;
  END IF;
  RAISE NOTICE 'PASS: Test 8 (Partial settlement with refund)';

  -- ----------------------------------------------------------------------------
  -- TEST 9: Settlement exceeding reserved
  -- ----------------------------------------------------------------------------
  v_result := public.reserve_credits(v_account_a, v_test_user_a, 10.0000, 'req_key_exceed', 'anthropic', 'claude-3-5-sonnet');
  v_res_exceed_id := (v_result->>'reservation_id')::UUID;

  v_error_caught := FALSE;
  BEGIN
    PERFORM public.settle_credit_reservation(v_res_exceed_id, 15.0000, v_test_user_a);
  EXCEPTION WHEN OTHERS THEN
    v_error_caught := TRUE;
  END;

  IF NOT v_error_caught THEN
    RAISE EXCEPTION 'TEST 9 FAILED: Over-settlement did not raise exception.';
  END IF;
  RAISE NOTICE 'PASS: Test 9 (Settlement exceeding reserved)';

  -- ----------------------------------------------------------------------------
  -- TEST 10: Duplicate settlement
  -- ----------------------------------------------------------------------------
  v_result := public.settle_credit_reservation(v_res_id, 25.0000, v_test_user_a);
  IF (v_result->>'status') != 'already_settled' THEN
    RAISE EXCEPTION 'TEST 10 FAILED: Duplicate settlement did not return already_settled: %', v_result;
  END IF;

  v_error_caught := FALSE;
  BEGIN
    PERFORM public.settle_credit_reservation(v_res_id, 20.0000, v_test_user_a);
  EXCEPTION WHEN OTHERS THEN
    v_error_caught := TRUE;
  END;

  IF NOT v_error_caught THEN
    RAISE EXCEPTION 'TEST 10 FAILED: Duplicate settlement with conflicting usage did not raise exception.';
  END IF;
  RAISE NOTICE 'PASS: Test 10 (Duplicate settlement idempotency and conflict check)';

  -- ----------------------------------------------------------------------------
  -- TEST 11: Cancellation with refund
  -- ----------------------------------------------------------------------------
  v_result := public.reserve_credits(v_account_a, v_test_user_a, 15.0000, 'req_key_cancel', 'anthropic', 'claude-3-5-sonnet');
  v_res_cancel_id := (v_result->>'reservation_id')::UUID;
  SELECT balance INTO v_balance FROM public.credit_accounts WHERE id = v_account_a;

  v_result := public.cancel_credit_reservation(v_res_cancel_id, v_test_user_a, 'Stream aborted by client');
  IF (v_result->>'status') != 'success' OR (v_result->>'amount_refunded')::NUMERIC != 15.0000 THEN
    RAISE EXCEPTION 'TEST 11 FAILED: Cancellation payload invalid: %', v_result;
  END IF;

  SELECT balance INTO v_balance FROM public.credit_accounts WHERE id = v_account_a;
  RAISE NOTICE 'PASS: Test 11 (Cancellation with 100 percent refund)';

  -- ----------------------------------------------------------------------------
  -- TEST 12: Duplicate cancellation
  -- ----------------------------------------------------------------------------
  v_result := public.cancel_credit_reservation(v_res_cancel_id, v_test_user_a);
  IF (v_result->>'status') != 'already_cancelled' OR (v_result->>'amount_refunded')::NUMERIC != 0.0000 THEN
    RAISE EXCEPTION 'TEST 12 FAILED: Duplicate cancellation did not return already_cancelled with 0 refund: %', v_result;
  END IF;
  RAISE NOTICE 'PASS: Test 12 (Duplicate cancellation idempotency)';

  -- ----------------------------------------------------------------------------
  -- TEST 13: Settlement after cancellation
  -- ----------------------------------------------------------------------------
  v_error_caught := FALSE;
  BEGIN
    PERFORM public.settle_credit_reservation(v_res_cancel_id, 10.0000, v_test_user_a);
  EXCEPTION WHEN OTHERS THEN
    v_error_caught := TRUE;
  END;

  IF NOT v_error_caught THEN
    RAISE EXCEPTION 'TEST 13 FAILED: Settlement after cancellation did not raise exception.';
  END IF;
  RAISE NOTICE 'PASS: Test 13 (Settlement after cancellation rejection)';

  -- ----------------------------------------------------------------------------
  -- TEST 14: Cancellation after settlement
  -- ----------------------------------------------------------------------------
  v_error_caught := FALSE;
  BEGIN
    PERFORM public.cancel_credit_reservation(v_res_id, v_test_user_a);
  EXCEPTION WHEN OTHERS THEN
    v_error_caught := TRUE;
  END;

  IF NOT v_error_caught THEN
    RAISE EXCEPTION 'TEST 14 FAILED: Cancellation after settlement did not raise exception.';
  END IF;
  RAISE NOTICE 'PASS: Test 14 (Cancellation after settlement rejection)';

  -- ----------------------------------------------------------------------------
  -- TEST 15: Unauthorized user account mismatch
  -- ----------------------------------------------------------------------------
  v_error_caught := FALSE;
  BEGIN
    -- User A attempting to reserve against Account B
    PERFORM public.reserve_credits(v_account_b, v_test_user_a, 10.0000, 'req_key_cross', 'anthropic', 'claude-3-5-sonnet');
  EXCEPTION WHEN OTHERS THEN
    v_error_caught := TRUE;
  END;

  IF NOT v_error_caught THEN
    RAISE EXCEPTION 'TEST 15 FAILED: Cross-tenant reservation did not raise exception.';
  END IF;

  v_error_caught := FALSE;
  BEGIN
    -- User B attempting to settle User A's reservation
    PERFORM public.settle_credit_reservation(v_res_exceed_id, 5.0000, v_test_user_b);
  EXCEPTION WHEN OTHERS THEN
    v_error_caught := TRUE;
  END;

  IF NOT v_error_caught THEN
    RAISE EXCEPTION 'TEST 15 FAILED: Cross-tenant settlement did not raise exception.';
  END IF;
  RAISE NOTICE 'PASS: Test 15 (Unauthorized cross-tenant mismatch rejection)';

  -- ----------------------------------------------------------------------------
  -- TEST 16: Ledger balance consistency (sum(amount) = balance)
  -- ----------------------------------------------------------------------------
  SELECT COALESCE(SUM(amount), 0.0000) INTO v_ledger_sum
  FROM public.credit_transactions
  WHERE account_id = v_account_a;

  SELECT balance INTO v_balance FROM public.credit_accounts WHERE id = v_account_a;

  IF v_ledger_sum != v_balance THEN
    RAISE EXCEPTION 'TEST 16 FAILED: Ledger consistency violated! Sum of transactions: %, Account balance: %',
      v_ledger_sum, v_balance;
  END IF;
  RAISE NOTICE 'PASS: Test 16 (Ledger balance consistency: sum(transactions) == account.balance)';

  -- ----------------------------------------------------------------------------
  -- TEST 17: Expired reservation persistence and safe refund (CRITICAL AUDIT ITEM)
  -- Proves that:
  -- 1. Expiration is committed without raising an exception.
  -- 2. 100% of reserved credits are returned to balance.
  -- 3. Refund ledger transaction is recorded.
  -- 4. Status transitions to 'expired'.
  -- 5. Subsequent settlement attempts return 'already_expired' with 0 charge / 0 refund.
  -- ----------------------------------------------------------------------------
  -- Create reservation of 5.0000 credits
  SELECT balance INTO v_balance_before FROM public.credit_accounts WHERE id = v_account_a;
  v_result := public.reserve_credits(v_account_a, v_test_user_a, 5.0000, 'req_key_stale', 'anthropic', 'claude-3-5-sonnet');
  v_res_expired_id := (v_result->>'reservation_id')::UUID;

  -- Backdate expires_at to simulate expired TTL
  UPDATE public.credit_reservations
  SET expires_at = pg_catalog.now() - INTERVAL '1 minute'
  WHERE id = v_res_expired_id;

  -- Settle the expired reservation. Must return structured 'expired' status without throwing exception.
  v_result := public.settle_credit_reservation(v_res_expired_id, 5.0000, v_test_user_a);

  IF (v_result->>'status') != 'expired' OR (v_result->>'amount_refunded')::NUMERIC != 5.0000 OR (v_result->>'amount_settled')::NUMERIC != 0.0000 THEN
    RAISE EXCEPTION 'TEST 17 FAILED: Expiration did not return structured payload: %', v_result;
  END IF;

  -- Verify reservation was atomically marked as 'expired'
  SELECT status INTO v_status FROM public.credit_reservations WHERE id = v_res_expired_id;
  IF v_status != 'expired' THEN
    RAISE EXCEPTION 'TEST 17 FAILED: Reservation status expected expired, got %', v_status;
  END IF;

  -- Verify account balance restored to balance_before
  SELECT balance INTO v_balance FROM public.credit_accounts WHERE id = v_account_a;
  IF v_balance != v_balance_before THEN
    RAISE EXCEPTION 'TEST 17 FAILED: Account balance not refunded after expiration (before=%, current=%)', v_balance_before, v_balance;
  END IF;

  -- Verify refund transaction exists in ledger
  SELECT id, amount, transaction_type INTO v_refund_tx
  FROM public.credit_transactions
  WHERE reservation_id = v_res_expired_id AND transaction_type = 'refund';

  IF NOT FOUND OR v_refund_tx.amount != 5.0000 THEN
    RAISE EXCEPTION 'TEST 17 FAILED: Ledger refund transaction missing or amount incorrect.';
  END IF;

  -- Verify subsequent settlement attempt returns 'already_expired' with 0 refund
  v_result := public.settle_credit_reservation(v_res_expired_id, 5.0000, v_test_user_a);
  IF (v_result->>'status') != 'already_expired' OR (v_result->>'amount_refunded')::NUMERIC != 0.0000 THEN
    RAISE EXCEPTION 'TEST 17 FAILED: Subsequent settlement did not return already_expired with 0 refund: %', v_result;
  END IF;

  -- Verify balance unchanged by subsequent attempt
  SELECT balance INTO v_balance FROM public.credit_accounts WHERE id = v_account_a;
  IF v_balance != v_balance_before THEN
    RAISE EXCEPTION 'TEST 17 FAILED: Subsequent settlement attempt mutated balance.';
  END IF;

  RAISE NOTICE 'PASS: Test 17 (Expired reservation safe refund persistence)';

  -- ----------------------------------------------------------------------------
  -- TEST 18: Transaction rollback on failure
  -- ----------------------------------------------------------------------------
  BEGIN
    -- Sub-block intended to fail
    PERFORM public.reserve_credits(v_account_a, v_test_user_a, 99999.0000, 'req_key_overflow', 'anthropic', 'claude-3-5-sonnet');
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  SELECT COALESCE(SUM(amount), 0.0000) INTO v_ledger_sum FROM public.credit_transactions WHERE account_id = v_account_a;
  SELECT balance INTO v_balance FROM public.credit_accounts WHERE id = v_account_a;

  IF v_ledger_sum != v_balance THEN
    RAISE EXCEPTION 'TEST 18 FAILED: Balance corrupted after aborted transaction!';
  END IF;
  RAISE NOTICE 'PASS: Test 18 (Transaction rollback integrity)';

  -- ----------------------------------------------------------------------------
  -- TEST 19: Terminal state race condition rejection
  -- ----------------------------------------------------------------------------
  -- Cancel on an already-expired reservation must return already_expired without refund
  v_result := public.cancel_credit_reservation(v_res_expired_id, v_test_user_a);
  IF (v_result->>'status') != 'already_expired' OR (v_result->>'amount_refunded')::NUMERIC != 0.0000 THEN
    RAISE EXCEPTION 'TEST 19 FAILED: Cancel on expired reservation did not return already_expired: %', v_result;
  END IF;
  RAISE NOTICE 'PASS: Test 19 (Terminal state conflict rejection across expired/cancelled)';

  -- ----------------------------------------------------------------------------
  -- TEST 20: Comprehensive ledger invariant verification across all states
  -- ----------------------------------------------------------------------------
  SELECT balance, reserved_balance INTO v_balance, v_reserved FROM public.credit_accounts WHERE id = v_account_a;
  SELECT COALESCE(SUM(amount), 0.0000) INTO v_ledger_sum FROM public.credit_transactions WHERE account_id = v_account_a;

  IF v_balance != v_ledger_sum THEN
    RAISE EXCEPTION 'TEST 20 FAILED: Ledger invariant violated! Balance %, Ledger sum %', v_balance, v_ledger_sum;
  END IF;

  -- Verify all balance_after values are positive and match account constraint
  IF EXISTS (
    SELECT 1 FROM public.credit_transactions
    WHERE account_id = v_account_a AND balance_after < 0
  ) THEN
    RAISE EXCEPTION 'TEST 20 FAILED: Negative balance_after detected in ledger!';
  END IF;

  -- Verify reserved balance matches remaining pending reservations
  SELECT COALESCE(SUM(amount_reserved), 0.0000) INTO v_ledger_sum
  FROM public.credit_reservations
  WHERE account_id = v_account_a AND status = 'pending';

  IF v_reserved != v_ledger_sum THEN
    RAISE EXCEPTION 'TEST 20 FAILED: Reserved balance mismatch! Account reserved %, Pending reservations sum %', v_reserved, v_ledger_sum;
  END IF;
  RAISE NOTICE 'PASS: Test 20 (Comprehensive cumulative ledger invariant verification)';

  -- ----------------------------------------------------------------------------
  -- TEST 21: Fail-closed request.jwt.claims authorization matrix
  -- ----------------------------------------------------------------------------
  -- Verify all untrusted, missing, malformed, non-object, authenticated, anon,
  -- and invalid/absent role JWT claims are rejected by all 3 RPCs.
  FOREACH v_claim_case IN ARRAY v_claim_cases LOOP
    PERFORM pg_catalog.set_config('request.jwt.claim.role', '', true);
    PERFORM pg_catalog.set_config('request.jwt.claims', v_claim_case, true);

    v_error_caught := FALSE;
    BEGIN
      PERFORM public.reserve_credits(v_account_a, v_test_user_a, 1.0000, 'req_key_untrusted', 'anthropic', 'claude-3-5-sonnet');
    EXCEPTION WHEN OTHERS THEN
      v_error_caught := TRUE;
    END;
    IF NOT v_error_caught THEN
      RAISE EXCEPTION 'TEST 21 FAILED: reserve_credits accepted invalid/untrusted claims: %', v_claim_case;
    END IF;

    v_error_caught := FALSE;
    BEGIN
      PERFORM public.settle_credit_reservation(v_res_id, 1.0000, v_test_user_a);
    EXCEPTION WHEN OTHERS THEN
      v_error_caught := TRUE;
    END;
    IF NOT v_error_caught THEN
      RAISE EXCEPTION 'TEST 21 FAILED: settle_credit_reservation accepted invalid/untrusted claims: %', v_claim_case;
    END IF;

    v_error_caught := FALSE;
    BEGIN
      PERFORM public.cancel_credit_reservation(v_res_id, v_test_user_a);
    EXCEPTION WHEN OTHERS THEN
      v_error_caught := TRUE;
    END;
    IF NOT v_error_caught THEN
      RAISE EXCEPTION 'TEST 21 FAILED: cancel_credit_reservation accepted invalid/untrusted claims: %', v_claim_case;
    END IF;
  END LOOP;

  -- Contradictory legacy GUC ('authenticated' while request.jwt.claims = 'service_role') must fail closed
  PERFORM pg_catalog.set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM pg_catalog.set_config('request.jwt.claim.role', 'authenticated', true);

  v_error_caught := FALSE;
  BEGIN
    PERFORM public.reserve_credits(v_account_a, v_test_user_a, 1.0000, 'req_key_mismatch', 'anthropic', 'claude-3-5-sonnet');
  EXCEPTION WHEN OTHERS THEN
    v_error_caught := TRUE;
  END;
  IF NOT v_error_caught THEN
    RAISE EXCEPTION 'TEST 21 FAILED: reserve_credits did not reject contradictory legacy claim.role!';
  END IF;

  -- Reset config
  PERFORM pg_catalog.set_config('request.jwt.claim.role', '', true);
  PERFORM pg_catalog.set_config('request.jwt.claims', '', true);
  RAISE NOTICE 'PASS: Test 21 (Fail-closed request.jwt.claims authorization guard blocks all untrusted/missing/malformed cases)';

  -- ----------------------------------------------------------------------------
  -- TEST 22: Function ownership, SECURITY DEFINER, search_path, and EXECUTE grants
  -- ----------------------------------------------------------------------------
  FOR v_fn_meta IN
    SELECT
      p.oid,
      p.proname,
      p.prosecdef,
      p.proconfig,
      pg_catalog.pg_get_userbyid(p.proowner) AS owner_name,
      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec,
      pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
      pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
      pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_exec
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('reserve_credits', 'settle_credit_reservation', 'cancel_credit_reservation')
  LOOP
    IF NOT v_fn_meta.prosecdef THEN
      RAISE EXCEPTION 'TEST 22 FAILED: % is not SECURITY DEFINER!', v_fn_meta.proname;
    END IF;
    IF v_fn_meta.proconfig IS NULL OR NOT ('search_path=' = ANY (v_fn_meta.proconfig)) THEN
      RAISE EXCEPTION 'TEST 22 FAILED: % missing SET search_path = ''''! (%)', v_fn_meta.proname, v_fn_meta.proconfig;
    END IF;
    IF v_fn_meta.owner_name != 'postgres' THEN
      RAISE EXCEPTION 'TEST 22 FAILED: % owner expected postgres, got %!', v_fn_meta.proname, v_fn_meta.owner_name;
    END IF;
    IF v_fn_meta.public_exec OR v_fn_meta.anon_exec OR v_fn_meta.auth_exec THEN
      RAISE EXCEPTION 'TEST 22 FAILED: % leaked EXECUTE privilege to public/anon/authenticated!', v_fn_meta.proname;
    END IF;
    IF NOT v_fn_meta.service_exec THEN
      RAISE EXCEPTION 'TEST 22 FAILED: % missing EXECUTE grant for service_role!', v_fn_meta.proname;
    END IF;
  END LOOP;
  RAISE NOTICE 'PASS: Test 22 (Ownership, SECURITY DEFINER, search_path, and service_role-only grants verified)';

  RAISE NOTICE '==================================================================';
  RAISE NOTICE 'ALL 22 TESTS PASSED SUCCESSFULLY! ZERO DEFECTS DETECTED.';
  RAISE NOTICE '==================================================================';
END;
$$;

-- Rollback the transaction harness so database remains clean
ROLLBACK;
