import { z } from "zod";

/** Accepts a JSON number or a decimal string, returns a canonical bigint string. */
export const paiseAmountSchema = z
  .union([z.number().int().safe().positive(), z.string().regex(/^\d+$/)])
  .transform((v) => v.toString())
  .refine((v) => BigInt(v) > 0n, "amount must be positive");

/** Accepts an id as a number or a decimal string, returns a string. */
export const bigintIdSchema = z
  .union([z.number().int().nonnegative().safe(), z.string().regex(/^\d+$/)])
  .transform((v) => v.toString());

export const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD");

export const limitSchema = z.coerce.number().int().min(1).max(100).default(20);
export const offsetSchema = z.coerce.number().int().min(0).default(0);
