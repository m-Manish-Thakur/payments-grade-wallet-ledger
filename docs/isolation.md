# Isolation lab

Two side-by-side sessions against PostgreSQL, reproduced with a script so the
output is deterministic. Run it against any database you have migrations on:

```bash
npx tsx scripts/isolation.ts
```

The script opens two connections (`A` and `B`) and prints the statements and
the values each session observes. Scratch tables live only for the duration of
the lab. Below is the actual captured output.

```text
=== 1. READ COMMITTED ===
A: BEGIN ISOLATION LEVEL READ COMMITTED
A: SELECT balance -> 1000
B: UPDATE iso_accounts SET balance = 1100 WHERE id = 1
B: COMMIT
A: SELECT balance again -> 1100  (sees the committed change)

=== 2. REPEATABLE READ ===
A: BEGIN ISOLATION LEVEL REPEATABLE READ
A: SELECT balance -> 1000
B: UPDATE iso_accounts SET balance = 1100 WHERE id = 1
B: COMMIT
A: SELECT balance again -> 1000  (still the first snapshot)

=== 3. SERIALIZABLE ===
A: BEGIN ISOLATION LEVEL SERIALIZABLE
B: BEGIN ISOLATION LEVEL SERIALIZABLE
A: SELECT balance -> 1000
B: SELECT balance -> 1000
A: UPDATE ... balance = balance - 100
A: COMMIT
B: UPDATE failed with SQLSTATE 40001 (could not serialize access due to concurrent update)

=== 4. REPEATABLE READ WITH A JOIN ===
A: BEGIN ISOLATION LEVEL REPEATABLE READ
A: JOIN -> balance=1000, owner=Asha
B: UPDATE iso_users.name = 'Asha K'; UPDATE balance = 1100; COMMIT
A: JOIN again -> balance=1000, owner=Asha  (snapshot held across both tables)
```

## What each case shows

### 1. Read Committed (PostgreSQL default)

Each statement gets a fresh snapshot. After B commits, A's **next statement**
sees the new value (`1100`). Read Committed gives no protection against a value
changing between two reads in the same transaction.

### 2. Repeatable Read

The first `SELECT` fixes the snapshot for the whole transaction. B's committed
change is invisible to A, which still reads `1000`. This is what makes a
multi-statement consistency check stable.

### 3. Serializable

Two transactions read `1000`, then both write based on that read. Serializable
detects the write skew / lost update and aborts one of them with:

```
ERROR: could not serialize access due to concurrent update  (SQLSTATE 40001)
```

The application must **retry** the loser. That retry logic is the cost of
Serializable.

### 4. Repeatable Read with a join

The snapshot guarantee is not per-table; it covers the whole transaction. Even
though B changed both `iso_users` and `iso_accounts` and committed, A's join
still returns the original rows (`Asha`, `1000`) from its snapshot.

## Manual reproduction with psql

Scratch setup (run once):

```sql
CREATE TABLE iso_accounts (id int PRIMARY KEY, balance bigint NOT NULL);
INSERT INTO iso_accounts VALUES (1, 1000);
```

Read Committed / Repeatable Read (`A` in one terminal, `B` in another):

```
-- Session A
BEGIN ISOLATION LEVEL READ COMMITTED;   -- then REPEATABLE READ for case 2
SELECT balance FROM iso_accounts WHERE id = 1;   -- 1000

-- Session B
UPDATE iso_accounts SET balance = 1100 WHERE id = 1;
COMMIT;

-- Session A
SELECT balance FROM iso_accounts WHERE id = 1;   -- 1100 (RC) / 1000 (RR)
COMMIT;
```

Serializable (`A` then `B`, interleaved):

```
-- Session A
BEGIN ISOLATION LEVEL SERIALIZABLE;
SELECT balance FROM iso_accounts WHERE id = 1;
UPDATE iso_accounts SET balance = balance - 100 WHERE id = 1;
COMMIT;
-- Session B
BEGIN ISOLATION LEVEL SERIALIZABLE;
SELECT balance FROM iso_accounts WHERE id = 1;
UPDATE iso_accounts SET balance = balance - 200 WHERE id = 1;  -- blocks, then 40001
```

## Decision for transfers

Transfers run at **Read Committed with explicit row locks**, not Serializable:

1. `BEGIN` (Read Committed).
2. `SELECT ... FROM accounts WHERE id = ANY(...) ORDER BY id ASC FOR UPDATE`
   locks both account rows. The fixed ascending order prevents deadlocks.
3. Re-read the locked balances and reject if the source wallet cannot cover it.
4. Insert the transfer and its two balanced ledger entries and update balances.
5. `COMMIT`.

Read Committed + row locks is enough here because the only shared state a
transfer races on is a small, known set of rows, and `FOR UPDATE` serialises
writers to those rows. A second transfer on the same wallet simply waits for the
first to commit. Serializable would give the same result but would also abort
and require retrying unrelated transactions that happened to touch overlapping
rows, lowering throughput under load for no additional safety on this path.

Repeatable Read is used where consistency across **many** statements matters:
the nightly reconciliation job reads all five checks from one snapshot so the
checks cannot disagree with each other.
