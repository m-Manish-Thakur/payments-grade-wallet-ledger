-- ============================================================================
-- 0002_seed_reference_data.sql
-- System accounts and default risk rules. Idempotent.
-- ============================================================================

INSERT INTO accounts (kind, owner_user_id, name, balance)
VALUES
  ('cash_in', NULL, 'cash-in', 0),
  ('cash_out', NULL, 'cash-out', 0),
  ('fee_revenue', NULL, 'fee-revenue', 0)
ON CONFLICT DO NOTHING;

INSERT INTO job_locks (job_name)
VALUES ('reconciliation'), ('risk_explain')
ON CONFLICT DO NOTHING;

INSERT INTO risk_rules
  (code, name, description, enabled, action, threshold_amount, threshold_count, window_minutes)
VALUES
  (
    'LARGE_AMOUNT',
    'Large amount',
    'Hold transfers whose amount is at or above the configured threshold (paise).',
    true,
    'hold',
    10000000,           -- 100,000.00 INR
    NULL,
    NULL
  ),
  (
    'HIGH_VELOCITY',
    'High velocity',
    'Flag a user who has made too many transfers in a short window.',
    true,
    'flag',
    NULL,
    10,
    10
  )
ON CONFLICT (code) DO NOTHING;

