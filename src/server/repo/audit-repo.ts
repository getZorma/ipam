/**
 * Schreibzugriff auf `audit_log` (nur INSERT). Lesende Abfragen ergänzt AP-03 in dieser Datei.
 */
import 'server-only';
import type { DbOrTx } from '../db/client';
import { auditLog } from '../db/schema';
import type { NewAuditLogRow } from './rows';

export async function insertAuditRow(db: DbOrTx, row: NewAuditLogRow): Promise<void> {
  await db.insert(auditLog).values(row);
}
