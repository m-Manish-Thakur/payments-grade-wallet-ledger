import { AccountRow } from "../modules/accounts/accounts.repo";
import {
  AuditRow,
  LedgerEntryRow,
  TransferRow,
} from "../modules/transfers/transfers.repo";
import { UserRow } from "../modules/users/users.repo";

export function serializeUser(u: UserRow) {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    phone: u.phone,
    kycStatus: u.kyc_status,
    createdAt: u.created_at,
    updatedAt: u.updated_at,
  };
}

export function serializeAccount(a: AccountRow) {
  return {
    id: a.id,
    kind: a.kind,
    ownerUserId: a.owner_user_id,
    name: a.name,
    currency: a.currency,
    balance: a.balance,
    status: a.status,
  };
}

export function serializeTransfer(t: TransferRow) {
  return {
    id: t.id,
    type: t.type,
    status: t.status,
    amount: t.amount,
    currency: t.currency,
    fromAccountId: t.from_account_id,
    toAccountId: t.to_account_id,
    reversalOfTransferId: t.reversal_of_transfer_id,
    createdByUserId: t.created_by_user_id,
    note: t.note,
    flagged: t.flagged,
    createdAt: t.created_at,
  };
}

export function serializeEntry(e: LedgerEntryRow) {
  return {
    id: e.id,
    transferId: e.transfer_id,
    accountId: e.account_id,
    direction: e.direction,
    amount: e.amount,
    createdAt: e.created_at,
  };
}

export function serializeAudit(a: AuditRow) {
  return {
    id: a.id,
    fromStatus: a.from_status,
    toStatus: a.to_status,
    changedBy: a.changed_by,
    reason: a.reason,
    createdAt: a.created_at,
  };
}
