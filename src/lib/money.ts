/** Money is always handled as a positive bigint number of paise. */

export function toPaise(value: string | number | bigint): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") {
    if (!Number.isInteger(value)) throw new Error("paise amount must be an integer");
    return BigInt(value);
  }
  if (!/^\d+$/.test(value)) throw new Error("paise amount must be a non-negative integer string");
  return BigInt(value);
}

/** Serialise a DB BIGINT string (or bigint) without losing precision. */
export function money(value: string | bigint | number): string {
  return value.toString();
}

export function formatPaise(value: string | bigint): string {
  const n = BigInt(value);
  const sign = n < 0n ? "-" : "";
  const abs = n < 0n ? -n : n;
  const rupees = abs / 100n;
  const paise = abs % 100n;
  return `${sign}${rupees.toString()}.${paise.toString().padStart(2, "0")}`;
}
