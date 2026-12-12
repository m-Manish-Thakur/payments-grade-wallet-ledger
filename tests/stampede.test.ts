import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { pool } from "../src/db/pool";
import { closeDb, initDb, resetDb, setRiskEnabled } from "./db";
import { api, createUserWithWallet, peer, topup } from "./helpers";

beforeAll(initDb);
afterAll(closeDb);
beforeEach(async () => {
  await resetDb();
  await setRiskEnabled(false);
});

describe("stampede acceptance test", () => {
  it(
    "50 of 100 concurrent 10-paise transfers succeed, wallet ends at zero, books balance (20 rounds)",
    async () => {
      const sender = await createUserWithWallet();
      const receiver = await createUserWithWallet();

      for (let round = 0; round < 20; round += 1) {
        const funded = await topup(sender.wallet.id, 500);
        expect(funded.status).toBe(201);

        const results = await Promise.all(
          Array.from({ length: 100 }, () => peer(sender.wallet.id, receiver.wallet.id, 10)),
        );

        const succeeded = results.filter((r) => r.status === 201);
        const insufficient = results.filter(
          (r) => r.status === 409 && r.body.code === "INSUFFICIENT_FUNDS",
        );

        expect(succeeded).toHaveLength(50);
        expect(insufficient).toHaveLength(50);

        const balance = await api.get(`/wallets/${sender.wallet.id}/balance`);
        expect(balance.status).toBe(200);
        expect(balance.body.balance).toBe("0");
        expect(BigInt(balance.body.balance)).toBeGreaterThanOrEqual(0n);
        expect(balance.body.ledgerBalance).toBe("0");
      }

      const { rows } = await pool.query<{ net: string }>(
        `SELECT COALESCE(SUM(CASE WHEN direction = 'debit' THEN amount ELSE -amount END), 0)::text AS net
           FROM ledger_entries`,
      );
      expect(rows[0].net).toBe("0");
    },
    180_000,
  );
});
