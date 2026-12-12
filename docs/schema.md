# Schema design

Money is stored as whole **paise** in `BIGINT` columns. There is no `FLOAT` or
`DOUBLE` anywhere. Balances follow one convention everywhere:

```
balance = SUM(credits) - SUM(debits)
debit  = money leaves the account
credit = money enters the account
```

A transfer's debits and credits always sum to the same amount, so the whole
ledger nets to zero.

## 1. Noun list — what became a table and why

| Noun in the brief | Table? | Why |
| --- | --- | --- |
| User | `users` | Has its own attributes (name, email, phone, KYC). |
| KYC status | No — column | A small enum with no attributes of its own: `users.kyc_status`. |
| Wallet | `accounts` (`kind = 'user_wallet'`) | A wallet is an account with an owner. |
| Main / savings wallet | No — rows | Same shape; distinguished by `accounts.name`. A user has many. |
| System accounts (cash-in, cash-out, fee revenue) | `accounts` rows (`kind <> 'user_wallet'`, `owner_user_id IS NULL`) | They must share the same double-entry machinery as wallets. |
| Currency | No — column + `CHECK (currency = 'INR')` | Exactly one value today; a lookup table would add joins for no benefit. |
| Transfer | `transfers` | The business event: type, status, amount, time. |
| Transfer type / status / amount / time | No — columns | Attributes of a transfer. |
| Reversal pointer | No — self FK `transfers.reversal_of_transfer_id` | A reversal is a transfer that points at another transfer. |
| Ledger entry | `ledger_entries` | The debit/credit line: the unit that must be immutable. |
| Debit / credit direction | No — column `direction` | Stored separately from a positive `amount` so intent is explicit. |
| Debit / credit amount | No — column `amount` | Always positive; direction carries the sign. |
| Balance | No — column + derivation | Stored on `accounts.balance`, recomputed nightly from entries. |
| Idempotency key | `idempotency_keys` | Needs a request hash, saved response and status per key. |
| Reconciliation report (run) | `reconciliation_runs` | One row per run: start, end, status, counts. |
| Mismatch / problem | `reconciliation_issues` | One row per problem found, with expected/actual. |
| Fraud rule | `risk_rules` | Thresholds and the hold/flag action live in the database. |
| Fraud flag / review result | `risk_flags` | One row per rule that fired, plus the LLM explanation/label. |
| Status-change audit entry | `transfer_audit_log` | Who changed a transfer's status, to what, and when. |
| Job lock | `job_locks` | One row per background job, locked with `FOR UPDATE NOWAIT`. |
| Statement question | No — request only | It is answered on the fly and not stored; nothing to model. |
| Fee | No separate table | A `fee` transfer credits the `fee_revenue` account. |
| LLM label / explanation | No — columns | Stored on `risk_flags` (`llm_label`, `llm_explanation`). |

## 2. Cardinality decisions

| Relationship | Cardinality | Where the key goes |
| --- | --- | --- |
| User ↔ Wallet | 1 : M | `accounts.owner_user_id` on the many side. |
| User ↔ Idempotency key | 1 : M | `idempotency_keys.user_id` (nullable for signup/admin scopes). |
| Transfer ↔ Ledger entry | 1 : M | `ledger_entries.transfer_id` on the many side. |
| Account ↔ Ledger entry | 1 : M | `ledger_entries.account_id` on the many side. |
| Transfer ↔ Account | M : N | Resolved by `ledger_entries`, which is also the mapping row (with `direction`, `amount`). |
| Transfer ↔ Transfer (reversal) | 0..1 : 0..1 | Self FK `transfers.reversal_of_transfer_id`; a partial unique index allows at most one reversal per transfer. |
| Transfer ↔ Audit entry | 1 : M | `transfer_audit_log.transfer_id`. |
| Risk rule ↔ Transfer | M : N | Mapping table `risk_flags` (also carries the decision/explanation). |
| Reconciliation run ↔ Issue | 1 : M | `reconciliation_issues.run_id`. |

## 3. ER diagram

```mermaid
erDiagram
    users ||--o{ accounts : owns
    users ||--o{ idempotency_keys : "scoped to"
    users ||--o{ transfers : creates

    accounts ||--o{ ledger_entries : "has lines"
    transfers ||--o{ ledger_entries : "has lines"
    transfers ||--o{ transfer_audit_log : "audited by"
    transfers ||--o{ risk_flags : "flagged by"
    transfers ||--o| transfers : "reversal_of"
    risk_rules ||--o{ risk_flags : fires

    reconciliation_runs ||--o{ reconciliation_issues : reports

    users {
        bigint id PK
        text name
        text email
        text phone
        text kyc_status
    }
    accounts {
        bigint id PK
        text kind
        bigint owner_user_id FK
        text name
        char currency
        bigint balance
        text status
    }
    transfers {
        bigint id PK
        text type
        text status
        bigint amount
        char currency
        bigint from_account_id FK
        bigint to_account_id FK
        bigint reversal_of_transfer_id FK
        bigint created_by_user_id FK
        text note
        boolean flagged
        timestamptz created_at
    }
    ledger_entries {
        bigint id PK
        bigint transfer_id FK
        bigint account_id FK
        text direction
        bigint amount
        timestamptz created_at
    }
    idempotency_keys {
        bigint id PK
        text scope
        bigint user_id FK
        uuid key
        text request_hash
        text status
        int response_status
        jsonb response_body
    }
    transfer_audit_log {
        bigint id PK
        bigint transfer_id FK
        text from_status
        text to_status
        text changed_by
        text reason
    }
    risk_rules {
        bigint id PK
        text code
        text action
        bigint threshold_amount
        int threshold_count
        int window_minutes
    }
    risk_flags {
        bigint id PK
        bigint transfer_id FK
        bigint rule_id FK
        text rule_code
        text action
        text decision_status
        text llm_label
        text llm_explanation
    }
    reconciliation_runs {
        bigint id PK
        text triggered_by
        text status
        int issues_found
    }
    reconciliation_issues {
        bigint id PK
        bigint run_id FK
        text check_name
        text entity_type
        bigint entity_id
        text expected
        text actual
    }
```

ASCII fallback:

```
users 1---M accounts 1---M ledger_entries M---1 transfers
                  \                                  |
                   \                                 +--M transfer_audit_log
                    +--M risk_flags M---1 risk_rules |
                                       \              |
                                        +--0..1 transfers (reversal_of)

users 1---M idempotency_keys
reconciliation_runs 1---M reconciliation_issues
job_locks (one row per job)
```

## 4. Constraints that make bad money states impossible

Enforced in PostgreSQL, not only in application code:

| Constraint | Where |
| --- | --- |
| Money is positive | `transfers.amount > 0`, `ledger_entries.amount > 0` |
| Direction is one of debit/credit | `ledger_entries.direction` CHECK |
| User wallet balance never negative | `accounts_user_wallet_non_negative` CHECK (`kind <> 'user_wallet' OR balance >= 0`) |
| System accounts may go negative | The CHECK above only applies to `user_wallet`. |
| Ledger entries are append-only | `ledger_entries_no_update` / `ledger_entries_no_delete` triggers raise on UPDATE/DELETE. |
| A transfer is a reversal iff it points at one | `transfers_reversal_link` CHECK |
| At most one reversal per transfer | partial unique index on `reversal_of_transfer_id` |
| Idempotency key unique per scope | `UNIQUE (scope, key)` |
| Exactly one account per system kind | partial unique index on `kind WHERE kind <> 'user_wallet'` |
| Ownership matches kind | `accounts_owner_matches_kind` CHECK |
| Only INR | `CHECK (currency = 'INR')` on accounts and transfers |

The "per-transfer debits equal credits" invariant cannot be a row-level CHECK
(it spans rows), so it is enforced by the application writing both legs in one
transaction and independently verified by the nightly reconciliation job.

## 5. Indexes

Every index speeds reads and slows writes, so only the real queries are indexed.

| Index | Supports |
| --- | --- |
| `ledger_entries_account_statement_idx (account_id, created_at DESC, id DESC)` | Statement pagination, per-account balance. |
| `ledger_entries_transfer_idx (transfer_id)` | Per-transfer balance check, transfer detail, reconciliation. |
| `transfers_created_by_created_idx (created_by_user_id, created_at DESC)` | HIGH_VELOCITY fraud rule. |
| `transfers_created_at_idx`, `transfers_(from|to)_account_idx` | Statements/Q&A that follow transfers. |
| `transfers_status_idx` | Held-queue and orphan checks. |
| `risk_flags_open_idx`, `risk_flags_explain_idx` | Admin queue, nightly explanation job. |
| `idempotency_scope_key_uniq (scope, key)` | The hard part of idempotency. |

## 6. Balance: stored, computed, or both?

**Both.** `accounts.balance` is a materialised running total, updated in the
same transaction as the ledger entries while the account row is locked. The
ledger is the source of truth and the nightly job recomputes every balance and
reports mismatches.

- Stored only: O(1) reads, but silently drifts if a bug bypasses the ledger.
- Computed only: always correct, but every read is O(entries) and you cannot
  cheaply enforce "never negative" under concurrency.
- Both: fast reads + an independent proof. The cost is one extra write per leg
  and the reconciliation job that catches drift.

## 7. Why wallets and system accounts share one table

Every ledger line points at "an account". If wallets and system accounts lived
in different tables, `ledger_entries` would need one FK per kind (or a nullable
pair), every balance query would union two tables, and the debit/credit
invariant would have two shapes. One `accounts` table gives a single FK, a
single balance convention, and a single place to lock rows. Only two things
differ, and both are expressed as columns: ownership (`owner_user_id` is NULL
for system accounts) and the non-negative rule (applies only to `user_wallet`).

## 8. Why none of email / phone / name is a primary key

They are data the platform does not control. Users change email and phone, they
are PII, emails are effectively case-insensitive, and phone formats vary. A key
that can change would corrupt every foreign reference. `users.id` is a
system-generated `BIGINT` identity; email and phone are enforced unique with
separate indexes (`lower(email)` and `phone`).

## 9. Assumptions

- Amounts in the API are integers in paise; responses return amounts as decimal
  strings to avoid JavaScript precision loss on `BIGINT`.
- A reversal moves money from the original destination back to the original
  source. If the destination has already spent the money, the reversal fails
  with `INSUFFICIENT_FUNDS`.
- Authentication/authorization is out of scope for this assignment; ownership
  is derived from the resource id in the path. Idempotency is scoped as
  `user:<id>`, `signup`, or `admin`.
- `fee` transfers are modelled (type + `fee_revenue` account) even though no
  endpoint charges a fee yet.
