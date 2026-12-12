import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { pool } from "../src/db/pool";
import { closeDb, initDb, resetDb, setRiskEnabled } from "./db";
import { api, createUserWithWallet, idem, topup } from "./helpers";

beforeAll(initDb);
afterAll(closeDb);
beforeEach(async () => {
  await resetDb();
  await setRiskEnabled(false);
});

async function countPeerTransfers(): Promise<number> {
  const { rows } = await pool.query<{ count: number }>(
    `SELECT COUNT(*)::int AS count FROM transfers WHERE type = 'peer'`,
  );
  return rows[0].count;
}

async function balanceOf(walletId: string): Promise<string> {
  const res = await api.get(`/wallets/${walletId}/balance`);
  return res.body.balance;
}

describe("idempotency", () => {
  it("same request 5 times in a row creates 1 transfer and returns 5 identical responses", async () => {
    const sender = await createUserWithWallet();
    const receiver = await createUserWithWallet();
    await topup(sender.wallet.id, 100_000);

    const key = idem();
    const body = { fromWalletId: sender.wallet.id, toWalletId: receiver.wallet.id, amount: 1500 };

    const responses = [];
    for (let i = 0; i < 5; i += 1) {
      responses.push(
        await api.post("/transfers").set("Idempotency-Key", key).send(body),
      );
    }

    for (const res of responses) {
      expect(res.status).toBe(201);
      expect(res.body).toEqual(responses[0].body);
    }
    expect(await countPeerTransfers()).toBe(1);
    expect(await balanceOf(receiver.wallet.id)).toBe("1500");
  });

  it("same key 10 times in parallel still creates exactly 1 transfer", async () => {
    const sender = await createUserWithWallet();
    const receiver = await createUserWithWallet();
    await topup(sender.wallet.id, 100_000);

    const key = idem();
    const body = { fromWalletId: sender.wallet.id, toWalletId: receiver.wallet.id, amount: 2000 };

    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        api.post("/transfers").set("Idempotency-Key", key).send(body),
      ),
    );

    for (const res of responses) {
      expect(res.status).toBe(201);
    }
    const ids = new Set(responses.map((r) => r.body.id));
    expect(ids.size).toBe(1);
    expect(await countPeerTransfers()).toBe(1);
    expect(await balanceOf(receiver.wallet.id)).toBe("2000");
  });

  it("same key with a different body returns 422 and moves no money", async () => {
    const sender = await createUserWithWallet();
    const receiver = await createUserWithWallet();
    await topup(sender.wallet.id, 100_000);

    const key = idem();
    const first = await api
      .post("/transfers")
      .set("Idempotency-Key", key)
      .send({ fromWalletId: sender.wallet.id, toWalletId: receiver.wallet.id, amount: 1000 });
    expect(first.status).toBe(201);

    const second = await api
      .post("/transfers")
      .set("Idempotency-Key", key)
      .send({ fromWalletId: sender.wallet.id, toWalletId: receiver.wallet.id, amount: 2000 });

    expect(second.status).toBe(422);
    expect(second.body.code).toBe("IDEMPOTENCY_KEY_REUSED");
    expect(await countPeerTransfers()).toBe(1);
    expect(await balanceOf(receiver.wallet.id)).toBe("1000");
  });

  it("rejects a POST without an Idempotency-Key with 400", async () => {
    const res = await api.post("/users").send({
      name: "No Key",
      email: "nokey@example.com",
      phone: "9000000001",
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("IDEMPOTENCY_KEY_REQUIRED");
  });
});
