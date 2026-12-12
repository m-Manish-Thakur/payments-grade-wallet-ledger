-- ============================================================================
-- 0001_init.sql
-- Payments-grade wallet ledger: core double-entry schema.
--
-- Conventions
--   * All money is stored as whole paise in BIGINT. Never float/double.
--   * Balance sign convention: balance = SUM(credits) - SUM(debits).
--     A debit moves money out of an account, a credit moves money in.
--   * A balanced transfer has SUM(debit) = SUM(credit).
-- ============================================================================

-- Generic updated_at maintenance -------------------------------------------
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- users
-- email / phone are user-supplied and mutable, so they are NOT primary keys.
-- A synthetic BIGINT identity key is stable and safe to reference.
-- ---------------------------------------------------------------------------
CREATE TABLE users (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        TEXT        NOT NULL,
  email       TEXT        NOT NULL,
  phone       TEXT        NOT NULL,
  kyc_status  TEXT        NOT NULL DEFAULT 'pending'
                CHECK (kyc_status IN ('pending', 'verified', 'rejected')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX users_email_ci_uniq ON users (lower(email));
CREATE UNIQUE INDEX users_phone_uniq ON users (phone);

CREATE TRIGGER users_set_updated_at
  BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- accounts
-- One table holds both user wallets and system accounts. Ledger entries can
-- reference any account with a single FK, and the double-entry invariants are
-- uniform. Only ownership and the non-negative rule differ.
-- ---------------------------------------------------------------------------
CREATE TABLE accounts (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind           TEXT        NOT NULL
                   CHECK (kind IN ('user_wallet', 'cash_in', 'cash_out', 'fee_revenue')),
  owner_user_id  BIGINT      NULL REFERENCES users(id) ON DELETE RESTRICT,
  name           TEXT        NOT NULL DEFAULT 'main',
  currency       CHAR(3)     NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  balance        BIGINT      NOT NULL DEFAULT 0,
  status         TEXT        NOT NULL DEFAULT 'active'
                   CHECK (status IN ('active', 'frozen', 'closed')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT accounts_owner_matches_kind CHECK (
    (kind = 'user_wallet' AND owner_user_id IS NOT NULL) OR
    (kind <> 'user_wallet' AND owner_user_id IS NULL)
  ),
  -- User wallets may never go negative. System accounts may.
  CONSTRAINT accounts_user_wallet_non_negative CHECK (
    kind <> 'user_wallet' OR balance >= 0
  )
);

-- Exactly one account per system kind.
CREATE UNIQUE INDEX accounts_system_kind_uniq
  ON accounts (kind)
  WHERE kind <> 'user_wallet';

CREATE INDEX accounts_owner_user_id_idx ON accounts (owner_user_id);

CREATE TRIGGER accounts_set_updated_at
  BEFORE UPDATE ON accounts
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- transfers
-- The business event. Amounts are positive; direction lives on ledger entries.
-- status: posted | held | reversed | cancelled | failed
--   posted    : money moved, has balanced entries
--   held      : fraud hold, NO entries and NO balance change yet
--   reversed  : was posted, then reversed; retains its original entries
--   cancelled : a held transfer rejected by an admin; never had entries
--   failed    : failed before posting; never had entries
-- ---------------------------------------------------------------------------
CREATE TABLE transfers (
  id                       BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  type                     TEXT        NOT NULL
                             CHECK (type IN ('topup', 'peer', 'withdrawal', 'fee', 'reversal')),
  status                   TEXT        NOT NULL DEFAULT 'posted'
                             CHECK (status IN ('posted', 'held', 'reversed', 'cancelled', 'failed')),
  amount                   BIGINT      NOT NULL CHECK (amount > 0),
  currency                 CHAR(3)     NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  from_account_id          BIGINT      NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  to_account_id            BIGINT      NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  reversal_of_transfer_id  BIGINT      NULL REFERENCES transfers(id) ON DELETE RESTRICT,
  created_by_user_id       BIGINT      NULL REFERENCES users(id) ON DELETE RESTRICT,
  note                     TEXT        NULL,
  flagged                  BOOLEAN     NOT NULL DEFAULT false,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT transfers_reversal_link CHECK (
    (type = 'reversal') = (reversal_of_transfer_id IS NOT NULL)
  )
);

-- A transfer can be reversed at most once.
CREATE UNIQUE INDEX transfers_reversal_of_uniq
  ON transfers (reversal_of_transfer_id)
  WHERE reversal_of_transfer_id IS NOT NULL;

CREATE INDEX transfers_created_at_idx ON transfers (created_at DESC, id DESC);
CREATE INDEX transfers_from_account_idx ON transfers (from_account_id);
CREATE INDEX transfers_to_account_idx ON transfers (to_account_id);
CREATE INDEX transfers_status_idx ON transfers (status);
CREATE INDEX transfers_created_by_created_idx
  ON transfers (created_by_user_id, created_at DESC);

CREATE TRIGGER transfers_set_updated_at
  BEFORE UPDATE ON transfers
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- ledger_entries
-- The immutable debit/credit lines. Amount is always positive; direction is
-- stored separately so the meaning of a line is explicit and checkable.
-- Append-only is enforced by triggers below.
-- ---------------------------------------------------------------------------
CREATE TABLE ledger_entries (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  transfer_id BIGINT      NOT NULL REFERENCES transfers(id) ON DELETE RESTRICT,
  account_id  BIGINT      NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  direction   TEXT        NOT NULL CHECK (direction IN ('debit', 'credit')),
  amount      BIGINT      NOT NULL CHECK (amount > 0),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Statement query: account's entries newest first.
CREATE INDEX ledger_entries_account_statement_idx
  ON ledger_entries (account_id, created_at DESC, id DESC);
-- Per-transfer checks and transfer detail.
CREATE INDEX ledger_entries_transfer_idx ON ledger_entries (transfer_id);

CREATE OR REPLACE FUNCTION reject_ledger_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'ledger_entries are append-only: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER ledger_entries_no_update
  BEFORE UPDATE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION reject_ledger_mutation();

CREATE TRIGGER ledger_entries_no_delete
  BEFORE DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION reject_ledger_mutation();

-- ---------------------------------------------------------------------------
-- idempotency_keys
-- scope + key is unique. scope is 'user:<id>' for user endpoints and 'admin'
-- for admin endpoints, so the same key namespace works across all POSTs.
-- ---------------------------------------------------------------------------
CREATE TABLE idempotency_keys (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  scope            TEXT        NOT NULL,
  user_id          BIGINT      NULL REFERENCES users(id) ON DELETE RESTRICT,
  key              UUID        NOT NULL,
  request_hash     TEXT        NOT NULL,
  status           TEXT        NOT NULL DEFAULT 'in_progress'
                     CHECK (status IN ('in_progress', 'completed', 'failed')),
  response_status  INTEGER     NULL,
  response_body    JSONB       NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT idempotency_scope_key_uniq UNIQUE (scope, key)
);

CREATE INDEX idempotency_created_at_idx ON idempotency_keys (created_at);

CREATE TRIGGER idempotency_keys_set_updated_at
  BEFORE UPDATE ON idempotency_keys
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- transfer_audit_log
-- Every status change, who made it and when.
-- ---------------------------------------------------------------------------
CREATE TABLE transfer_audit_log (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  transfer_id  BIGINT      NOT NULL REFERENCES transfers(id) ON DELETE RESTRICT,
  from_status  TEXT        NULL,
  to_status    TEXT        NOT NULL,
  changed_by   TEXT        NOT NULL,
  reason       TEXT        NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX transfer_audit_log_transfer_idx
  ON transfer_audit_log (transfer_id, created_at);

-- ---------------------------------------------------------------------------
-- risk_rules / risk_flags
-- Thresholds live in the database, not in code.
-- action: hold => transfer is held, no money moves; flag => allowed, flagged.
-- ---------------------------------------------------------------------------
CREATE TABLE risk_rules (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code             TEXT        NOT NULL UNIQUE,
  name             TEXT        NOT NULL,
  description      TEXT        NOT NULL,
  enabled          BOOLEAN     NOT NULL DEFAULT true,
  action           TEXT        NOT NULL CHECK (action IN ('hold', 'flag')),
  threshold_amount BIGINT      NULL,
  threshold_count  INTEGER     NULL,
  window_minutes   INTEGER     NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE risk_flags (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  transfer_id     BIGINT      NOT NULL REFERENCES transfers(id) ON DELETE RESTRICT,
  rule_id         BIGINT      NULL REFERENCES risk_rules(id) ON DELETE SET NULL,
  rule_code       TEXT        NOT NULL,
  action          TEXT        NOT NULL CHECK (action IN ('hold', 'flag')),
  decision_status TEXT        NOT NULL DEFAULT 'open'
                    CHECK (decision_status IN ('open', 'released', 'reversed')),
  llm_label       TEXT        NULL
                    CHECK (llm_label IN ('likely_ok', 'review', 'likely_fraud')),
  llm_explanation TEXT        NULL,
  explained_at    TIMESTAMPTZ NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX risk_flags_transfer_idx ON risk_flags (transfer_id);
CREATE INDEX risk_flags_open_idx ON risk_flags (created_at) WHERE decision_status = 'open';
CREATE INDEX risk_flags_explain_idx ON risk_flags (created_at)
  WHERE explained_at IS NULL;

CREATE TRIGGER risk_flags_set_updated_at
  BEFORE UPDATE ON risk_flags
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- reconciliation_runs / reconciliation_issues
-- ---------------------------------------------------------------------------
CREATE TABLE reconciliation_runs (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  triggered_by  TEXT        NOT NULL CHECK (triggered_by IN ('cron', 'manual')),
  status        TEXT        NOT NULL DEFAULT 'running'
                  CHECK (status IN ('running', 'completed', 'failed')),
  started_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at   TIMESTAMPTZ NULL,
  checks_total  INTEGER     NOT NULL DEFAULT 5,
  checks_passed INTEGER     NOT NULL DEFAULT 0,
  issues_found  INTEGER     NOT NULL DEFAULT 0,
  error         TEXT        NULL
);

CREATE TABLE reconciliation_issues (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id       BIGINT      NOT NULL REFERENCES reconciliation_runs(id) ON DELETE CASCADE,
  check_name   TEXT        NOT NULL,
  entity_type  TEXT        NOT NULL,
  entity_id    BIGINT      NULL,
  expected     TEXT        NULL,
  actual       TEXT        NULL,
  details      JSONB       NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX reconciliation_issues_run_idx ON reconciliation_issues (run_id);

-- ---------------------------------------------------------------------------
-- job_locks
-- One row per job; a run takes SELECT ... FOR UPDATE NOWAIT on the row.
-- ---------------------------------------------------------------------------
CREATE TABLE job_locks (
  job_name  TEXT        PRIMARY KEY,
  locked_at TIMESTAMPTZ NULL,
  locked_by TEXT        NULL
);

