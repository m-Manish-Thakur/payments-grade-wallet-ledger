import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { pool } from "../src/db/pool";
import { runRiskExplainJob } from "../src/jobs/riskExplain.job";
import { closeDb, initDb, resetDb, setLargeAmountThreshold, setRiskEnabled } from "./db";
import { api, createUserWithWallet, idem, peer, topup } from "./helpers";

beforeAll(initDb);
afterAll(closeDb);
beforeEach(async () => {
  await resetDb();
  await setRiskEnabled(false);
});

async function balanceOf(walletId: string): Promise<string> {
  const res = await api.get(`/wallets/${walletId}/balance`);
  return res.body.balance;
}

async function enableLargeAmountHold(threshold: string): Promise<void> {
  await setLargeAmountThreshold(threshold);
  await setRiskEnabled(true);
}

describe("fraud holds", () => {
  it("holds a large transfer, moves no money, then releases it on admin decision", async () => {
    const sender = await createUserWithWallet();
    const receiver = await createUserWithWallet();
    await topup(sender.wallet.id, 500_000);
    await enableLargeAmountHold("100000");

    const held = await peer(sender.wallet.id, receiver.wallet.id, 200_000);
    expect(held.status).toBe(202);
    expect(held.body.status).toBe("held");
    expect(held.body.held).toBe(true);
    expect(held.body.flags).toContain("LARGE_AMOUNT");

    expect(await balanceOf(sender.wallet.id)).toBe("500000");
    expect(await balanceOf(receiver.wallet.id)).toBe("0");

    const detail = await api.get(`/transfers/${held.body.id}`);
    expect(detail.body.transfer.status).toBe("held");
    expect(detail.body.entries).toHaveLength(0);
    expect(detail.body.flags.map((f: { ruleCode: string }) => f.ruleCode)).toContain(
      "LARGE_AMOUNT",
    );

    const queue = await api.get("/admin/risk/queue");
    expect(queue.body.items.some((t: { id: string }) => t.id === held.body.id)).toBe(true);

    const released = await api
      .post(`/admin/risk/${held.body.id}/decision`)
      .set("Idempotency-Key", idem())
      .send({ decision: "release" });
    expect(released.status).toBe(200);
    expect(released.body.status).toBe("posted");
    expect(await balanceOf(sender.wallet.id)).toBe("300000");
    expect(await balanceOf(receiver.wallet.id)).toBe("200000");

    await runRiskExplainJob();
    const explained = await api.get(`/transfers/${held.body.id}`);
    expect(explained.body.flags[0].llmLabel).toBe("review");
    expect(explained.body.flags[0].llmExplanation).toBeTruthy();
  });

  it("cancels a held transfer on a reverse decision without moving money", async () => {
    const sender = await createUserWithWallet();
    const receiver = await createUserWithWallet();
    await topup(sender.wallet.id, 500_000);
    await enableLargeAmountHold("100000");

    const held = await peer(sender.wallet.id, receiver.wallet.id, 200_000);
    expect(held.status).toBe(202);

    const cancelled = await api
      .post(`/admin/risk/${held.body.id}/decision`)
      .set("Idempotency-Key", idem())
      .send({ decision: "reverse" });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe("cancelled");

    expect(await balanceOf(sender.wallet.id)).toBe("500000");
    expect(await balanceOf(receiver.wallet.id)).toBe("0");

    const detail = await api.get(`/transfers/${held.body.id}`);
    expect(detail.body.entries).toHaveLength(0);
    const { rows } = await pool.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM ledger_entries WHERE transfer_id = $1`,
      [held.body.id],
    );
    expect(rows[0].count).toBe(0);
  });
});
