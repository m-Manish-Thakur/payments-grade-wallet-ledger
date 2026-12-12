import { Router } from "express";
import { z } from "zod";
import { asyncHandler } from "../../lib/asyncHandler";
import { Errors } from "../../lib/errors";
import { decodeCursor } from "../../lib/pagination";
import { bigintIdSchema, limitSchema, offsetSchema } from "../../lib/schemas";
import { parseOrThrow } from "../../lib/validate";
import { getWalletBalance, getWalletStatement } from "./wallets.service";

const router = Router();

const walletParams = z.object({ id: bigintIdSchema });
const statementQuery = z.object({
  limit: limitSchema,
  offset: offsetSchema,
  cursor: z.string().min(1).optional(),
});

router.get(
  "/:id/balance",
  asyncHandler(async (req, res) => {
    const { id } = parseOrThrow(walletParams, req.params);
    const result = await getWalletBalance(id);
    res.status(200).json(result);
  }),
);

router.get(
  "/:id/statement",
  asyncHandler(async (req, res) => {
    const { id } = parseOrThrow(walletParams, req.params);
    const query = parseOrThrow(statementQuery, req.query);

    let cursor = null;
    if (query.cursor) {
      cursor = decodeCursor(query.cursor);
      if (!cursor) throw Errors.validation("Invalid cursor");
    }

    const result = await getWalletStatement(id, {
      limit: query.limit,
      offset: query.offset,
      cursor,
    });
    res.status(200).json(result);
  }),
);

export default router;
