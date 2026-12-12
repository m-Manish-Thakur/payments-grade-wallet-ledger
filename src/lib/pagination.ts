import { z } from "zod";

const cursorSchema = z.object({
  createdAt: z.string(),
  id: z.string(),
});

export interface StatementCursor {
  createdAt: string;
  id: string;
}

export function encodeCursor(createdAt: Date | string, id: string): string {
  const iso = createdAt instanceof Date ? createdAt.toISOString() : createdAt;
  return Buffer.from(JSON.stringify({ createdAt: iso, id }), "utf8").toString("base64url");
}

export function decodeCursor(cursor: string): StatementCursor | null {
  try {
    const json = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    const parsed = cursorSchema.safeParse(json);
    if (!parsed.success) return null;
    if (Number.isNaN(Date.parse(parsed.data.createdAt))) return null;
    if (!/^\d+$/.test(parsed.data.id)) return null;
    return parsed.data;
  } catch {
    return null;
  }
}
