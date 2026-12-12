import { randomInt, randomUUID } from "node:crypto";
import request from "supertest";
import { app } from "../src/http/app";

export const api = request(app);

export function idem(): string {
  return randomUUID();
}

function uniqPhone(): string {
  return `9${String(randomInt(0, 1_000_000_000)).padStart(9, "0")}`;
}

export async function createUser(overrides: Record<string, unknown> = {}) {
  const suffix = randomUUID().slice(0, 8);
  return api
    .post("/users")
    .set("Idempotency-Key", idem())
    .send({
      name: `User ${suffix}`,
      email: `${suffix}@example.com`,
      phone: uniqPhone(),
      ...overrides,
    });
}

export async function createWallet(userId: string, name = "main") {
  return api.post(`/users/${userId}/wallets`).set("Idempotency-Key", idem()).send({ name });
}

export async function createUserWithWallet(overrides: Record<string, unknown> = {}) {
  const userRes = await createUser(overrides);
  const walletRes = await createWallet(userRes.body.id);
  return { user: userRes.body, wallet: walletRes.body };
}

export async function topup(walletId: string, amount: number, note?: string) {
  return api
    .post("/transfers/topup")
    .set("Idempotency-Key", idem())
    .send({ walletId, amount, note });
}

export async function peer(
  fromWalletId: string,
  toWalletId: string,
  amount: number,
  note?: string,
) {
  return api
    .post("/transfers")
    .set("Idempotency-Key", idem())
    .send({ fromWalletId, toWalletId, amount, note });
}

export async function withdraw(walletId: string, amount: number, note?: string) {
  return api
    .post("/transfers/withdraw")
    .set("Idempotency-Key", idem())
    .send({ walletId, amount, note });
}
