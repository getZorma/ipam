/**
 * VPN-Hinweis beim Anlegen von Prefixen und Netzen (Welle 3, Punkt „checkPrefixConflicts“).
 *
 * Entscheidung: Eine Überschneidung mit einem per VPN verbundenen Standort verhindert das
 * Anlegen NICHT – Netze werden oft vor dem Tunnel dokumentiert, und die VPN-Konfliktseite
 * listet jede offene Überschneidung ohnehin. Stattdessen erhält der Aufrufer einen Hinweis.
 *
 * Kein Zyklus: Der VPN-Service hängt vom Prefix-/Netz-Service ab (Transfernetze), nicht
 * umgekehrt. Deshalb rufen die Einstiegspunkte (Route Handler, Server Actions) diese Funktion
 * NACH dem erfolgreichen Anlegen auf – Prefix- und Netz-Service kennen das VPN-Modul nicht.
 * Nach dem Anlegen ist der neue Prefix Teil des Graphen; gemeldet werden die offenen, nicht
 * überschriebenen Konflikte, an denen er beteiligt ist. Liegt er innerhalb eines Blocks, den
 * sein Standort bereits routet, entsteht kein neuer Konflikt und die Liste bleibt leer.
 */
import 'server-only';
import { can } from '../../authz/can';
import type { Actor } from '../../authz/types';
import type { PrefixWarnings, VpnConflictDto } from '../../contracts/vpn';
import { logger } from '../../log';
import { vpnService } from './index';

interface CreatedPrefix {
  id: number;
  site: { id: number } | null;
}

/**
 * Offene VPN-Überschneidungen, an denen der soeben angelegte Prefix beteiligt ist. Leer für
 * standortlose Prefixe (kein Standort routet sie) und für Akteure ohne `vpn.read`. Wirft nie:
 * Der Hinweis darf ein bereits geschriebenes Netz nicht als Fehler erscheinen lassen.
 */
export async function vpnConflictsForPrefix(
  actor: Actor,
  prefix: CreatedPrefix,
): Promise<VpnConflictDto[]> {
  if (!prefix.site || !can(actor, 'vpn.read', { siteId: prefix.site.id })) return [];
  try {
    const conflicts = await vpnService.listConflicts(actor);
    return conflicts.filter(
      (c) => !c.overridden && (c.prefixAId === prefix.id || c.prefixBId === prefix.id),
    );
  } catch (error) {
    logger.warn({ err: error, prefixId: prefix.id }, 'VPN-Hinweis nicht ermittelbar');
    return [];
  }
}

/** Ergänzt die Antwort um `warnings`, wenn es etwas zu melden gibt (sonst unverändert). */
export async function withVpnWarnings<T extends object>(
  actor: Actor,
  result: T,
  prefix: CreatedPrefix,
): Promise<T & { warnings?: PrefixWarnings }> {
  const vpnConflicts = await vpnConflictsForPrefix(actor, prefix);
  return vpnConflicts.length > 0 ? { ...result, warnings: { vpnConflicts } } : result;
}
