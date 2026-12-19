/**
 * `audit.record()` – schreibt einen Audit-Eintrag in derselben Transaktion wie die Änderung
 * (Plan A §1.2, Gesamtplan §3). Grundfassung aus AP-00; Besitzer AP-03.
 *
 *   await withTx(async (tx) => {
 *     …Änderung…
 *     await audit.record(tx, actor, { action: 'address.update', entityType: 'address', … });
 *   });
 */
import 'server-only';
import type { AuditActorRef, AuditEntryInput } from '../contracts/audit';
import type { AuditActorType, AuthMethod } from '../contracts/enums';
import type { DbOrTx } from '../db/client';
import { insertAuditRow } from '../repo/audit-repo';

interface ActorColumns {
  actorUserId: number | null;
  actorLabel: string;
  actorType: AuditActorType;
  authMethod: AuthMethod | null;
  ip: string | null;
  requestId: string | null;
}

function actorColumns(actor: AuditActorRef): ActorColumns {
  if ('kind' in actor) {
    if (actor.kind === 'system') {
      return {
        actorUserId: null,
        actorLabel: actor.label,
        actorType: 'system',
        authMethod: 'system',
        ip: null,
        requestId: actor.requestId ?? null,
      };
    }
    return {
      actorUserId: null,
      actorLabel: actor.label,
      actorType: 'user',
      authMethod: null,
      ip: actor.ip,
      requestId: actor.requestId ?? null,
    };
  }
  return {
    actorUserId: actor.authMethod === 'system' ? null : actor.userId,
    actorLabel: actor.displayName,
    actorType:
      actor.authMethod === 'system'
        ? 'system'
        : actor.authMethod === 'api_token'
          ? 'token'
          : 'user',
    authMethod: actor.authMethod,
    ip: actor.ip,
    requestId: actor.requestId,
  };
}

export async function record(
  tx: DbOrTx,
  actor: AuditActorRef,
  entry: AuditEntryInput,
): Promise<void> {
  await insertAuditRow(tx, {
    ...actorColumns(actor),
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId,
    entityLabel: entry.entityLabel?.slice(0, 255) ?? null,
    customerId: entry.customerId ?? null,
    siteId: entry.siteId ?? null,
    diff: entry.diff ?? null,
    reason: entry.reason ?? null,
  });
}
