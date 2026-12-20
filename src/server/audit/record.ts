/**
 * `audit.record()` – schreibt einen Audit-Eintrag in derselben Transaktion wie die Änderung
 * (Plan A §1.2, Gesamtplan §3). Besitzer AP-03.
 *
 *   await withTx(async (tx) => {
 *     …Änderung…
 *     await audit.record(tx, actor, {
 *       action: 'address.update',
 *       entityType: 'address',
 *       entityId: row.id,
 *       entityLabel: row.addressText,
 *       // Effektiver Mandant/Standort ZUM ZEITPUNKT – Grundlage der Kundensicht und der
 *       // Standortfilter: Adresse = customer_id ?? effective_customer_id des Netzes.
 *       customerId: row.customerId ?? network.effectiveCustomerId,
 *       siteId: network.siteId,
 *       diff: audit.diff(before, after),
 *     });
 *   });
 *
 * Konventionen:
 * - `customerId` ist der Mandant, dem das Objekt zum Zeitpunkt gehört (bei Entzug der bisherige).
 *   Kunden sehen im Verlauf ausschließlich Einträge mit ihrem `customerId` – fehlt er, bleibt
 *   der Eintrag für Kunden unsichtbar.
 * - Die Differenz wird vor dem Schreiben bereinigt (JSON-tauglich, ohne Secrets).
 * - `network.gateways.update` verlangt eine Begründung (`reason`).
 */
import 'server-only';
import {
  AUDIT_ACTIONS,
  AUDIT_ENTITY_TYPES,
  type AuditActorRef,
  type AuditEntryInput,
} from '../contracts/audit';
import type { AuditActorType, AuthMethod } from '../contracts/enums';
import type { DbOrTx } from '../db/client';
import { insertAuditRow } from '../repo/audit-repo';
import { sanitizeDiff } from './diff';

/** Aktionen, die ohne Begründung nicht protokolliert werden dürfen (A §2.3). */
export const AUDIT_REASON_REQUIRED: readonly string[] = ['network.gateways.update'];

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
  const isSystem = actor.authMethod === 'system';
  return {
    actorUserId: isSystem ? null : actor.userId,
    actorLabel: actor.displayName,
    actorType: isSystem ? 'system' : actor.authMethod === 'api_token' ? 'token' : 'user',
    authMethod: actor.authMethod,
    ip: actor.ip,
    requestId: actor.requestId,
  };
}

const cut = (value: string | null | undefined, max: number): string | null => {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed.slice(0, max);
};

export async function record(
  tx: DbOrTx,
  actor: AuditActorRef,
  entry: AuditEntryInput,
): Promise<void> {
  // Programmierfehler früh und laut melden – ein fehlerhafter Eintrag bricht die Änderung ab.
  if (!(AUDIT_ACTIONS as readonly string[]).includes(entry.action)) {
    throw new Error(`audit.record(): unbekannte Aktion ${String(entry.action)}`);
  }
  if (!(AUDIT_ENTITY_TYPES as readonly string[]).includes(entry.entityType)) {
    throw new Error(`audit.record(): unbekannter Objekttyp ${String(entry.entityType)}`);
  }
  const reason = cut(entry.reason, 500);
  if (AUDIT_REASON_REQUIRED.includes(entry.action) && !reason) {
    throw new Error(`audit.record(): ${entry.action} verlangt eine Begründung`);
  }

  const columns = actorColumns(actor);
  await insertAuditRow(tx, {
    ...columns,
    actorLabel: cut(columns.actorLabel, 255) ?? '—',
    ip: cut(columns.ip, 45),
    requestId: cut(columns.requestId, 64),
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId,
    entityLabel: cut(entry.entityLabel, 255),
    customerId: entry.customerId ?? null,
    siteId: entry.siteId ?? null,
    diff: sanitizeDiff(entry.diff),
    reason,
  });
}
