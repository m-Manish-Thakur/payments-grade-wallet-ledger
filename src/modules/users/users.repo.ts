import { Queryable } from "../../db/pool";

export type KycStatus = "pending" | "verified" | "rejected";

export interface UserRow {
  id: string;
  name: string;
  email: string;
  phone: string;
  kyc_status: KycStatus;
  created_at: Date;
  updated_at: Date;
}

export interface NewUser {
  name: string;
  email: string;
  phone: string;
  kycStatus?: KycStatus;
}

const USER_COLUMNS = "id, name, email, phone, kyc_status, created_at, updated_at";

export async function insertUser(db: Queryable, user: NewUser): Promise<UserRow> {
  const { rows } = await db.query<UserRow>(
    `INSERT INTO users (name, email, phone, kyc_status)
          VALUES ($1, $2, $3, $4)
       RETURNING ${USER_COLUMNS}`,
    [user.name, user.email, user.phone, user.kycStatus ?? "pending"],
  );
  return rows[0];
}

export async function getUserById(db: Queryable, id: string): Promise<UserRow | null> {
  const { rows } = await db.query<UserRow>(
    `SELECT ${USER_COLUMNS} FROM users WHERE id = $1`,
    [id],
  );
  return rows[0] ?? null;
}
