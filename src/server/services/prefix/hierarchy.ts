/**
 * Einordnen eines Prefix in die Hierarchie (A §1.3) – gemeinsam genutzt von
 * `prefixService.createContainer()/restore()` und `networkService.createNetwork()`.
 *
 * Voraussetzung: Der Aufrufer hat `lockAddressSpace(tx, family)` als erste Anweisung seiner
 * Transaktion ausgeführt. Erst dadurch ist die Prüfung race-frei (A §1.4).
 *
 * Zwei CIDR-Blöcke sind entweder disjunkt oder einer enthält den anderen. Daraus folgt:
 * - Elternteil = längster vorhandener Kandidaten-Vorfahr (Punktabfrage, kein Bereichsscan).
 * - Kein Vorfahr darf ein Netz sein (Netze sind Blätter).
 * - Liegen bestehende Prefixe innerhalb des neuen Blocks, muss er ein Container sein; die
 *   bisher am selben Elternteil hängenden Prefixe werden auf ihn umgehängt.
 * - Hat der Elternprefix einen Standort, erbt das Kind ihn zwingend; `effective_customer_id`
 *   wird vom Elternteil übernommen.
 */
import 'server-only';
import { type IpPrefix, candidateAncestors, formatPrefix } from '@/lib/ip';
import { audit } from '../../audit';
import type { Actor, ResourceRef } from '../../authz/types';
import type { PrefixKind } from '../../contracts/enums';
import type { Tx } from '../../db/tx';
import { ConflictError } from '../../errors';
import {
  type DescendantRow,
  findByPoints,
  findDescendants,
  setParent,
} from '../../repo/prefix-repo';
import type { PrefixRow } from '../../repo/rows';
import { toBlock, toPoints } from './shared';

/**
 * Höchstzahl einzelner `prefix.reparent`-Einträge je Vorgang (wie die Obergrenze beim Aufteilen).
 * Hängt ein Vorgang mehr Prefixe um, nennt der Eintrag des Containers Anzahl und Kappung
 * ({@link reparentSummary}) – die Transaktion unter Adressraum-Sperre bleibt so kurz.
 */
export const REPARENT_AUDIT_LIMIT = 1024;

/** Zusatzfelder für den Audit-Eintrag des Containers. */
export function reparentSummary(key: 'adoptedChildren' | 'movedChildren', count: number) {
  return {
    [key]: count,
    ...(count > REPARENT_AUDIT_LIMIT ? { reparentEntriesLimitedTo: REPARENT_AUDIT_LIMIT } : {}),
  };
}

export interface Placement {
  parent: PrefixRow | null;
  /** Standort nach Vererbung. */
  siteId: number | null;
  /** Vom Elternteil geerbt. */
  effectiveCustomerId: number | null;
  /** Bestehende Prefixe innerhalb des Blocks, die bisher am selben Elternteil hingen. */
  adopted: DescendantRow[];
}

export interface PlacementOptions {
  kind: PrefixKind;
  /** Gewünschter Standort; `null`/`undefined` = vom Elternteil erben bzw. standortlos. */
  requestedSiteId: number | null | undefined;
  /**
   * Rechteprüfung am ermittelten Objektbezug. Läuft, bevor ein Standortkonflikt gemeldet wird –
   * wer am Standort des Elternprefix nicht schreiben darf, erhält 403 und keine Details.
   */
  authorize: (resource: ResourceRef) => void;
}

/** Prüft Überlappung und Hierarchieregeln und ermittelt Elternteil, Standort und Kunde. */
export async function planPlacement(
  tx: Tx,
  prefix: IpPrefix,
  options: PlacementOptions,
): Promise<Placement> {
  const cidr = formatPrefix(prefix);

  // Der Block selbst und alle möglichen Vorfahren in einer Punktabfrage.
  const hits = await findByPoints(
    tx,
    prefix.family,
    toPoints([prefix, ...candidateAncestors(prefix)]),
  );
  const ancestors = hits.filter((row) => row.prefixLen < prefix.prefixLen);
  const parent = ancestors.reduce<PrefixRow | null>(
    (best, row) => (best === null || row.prefixLen > best.prefixLen ? row : best),
    null,
  );
  const parentSiteId = parent?.siteId ?? null;
  const requested = options.requestedSiteId ?? null;
  const siteId = parentSiteId ?? requested;
  const effectiveCustomerId = parent?.effectiveCustomerId ?? null;

  // Erst das Recht an der Stelle, an der der Prefix entstünde – danach die Konflikte. Wer dort
  // nicht schreiben darf, erfährt nichts über bestehende Prefixe anderer Standorte.
  options.authorize({ siteId, customerId: effectiveCustomerId });

  if (hits.length > ancestors.length) {
    throw new ConflictError('prefix_overlap', {
      detail: `${cidr} existiert bereits.`,
      details: { cidr },
    });
  }
  const blockingNetwork = ancestors.find((row) => row.kind === 'network');
  if (blockingNetwork) {
    throw new ConflictError('prefix_parent_is_network', {
      detail: `${cidr} liegt innerhalb des Netzes ${blockingNetwork.cidr}.`,
      details: { cidr, network: blockingNetwork.cidr },
    });
  }

  const descendants = await findDescendants(tx, toBlock(prefix));
  if (options.kind === 'network' && descendants.length > 0) {
    throw new ConflictError('prefix_must_be_container', {
      detail: `${cidr} enthält bereits ${descendants.length} Prefixe.`,
      details: { cidr, contained: descendants.length },
    });
  }
  if (parentSiteId !== null && requested !== null && requested !== parentSiteId) {
    throw new ConflictError('prefix_site_mismatch', {
      detail: `Der Elternprefix ${parent!.cidr} gehört zu einem anderen Standort.`,
      details: { cidr, parent: parent!.cidr },
    });
  }
  // Kinder erben den Standort zwingend: Ein Container mit Standort nimmt keine Prefixe
  // anderer Standorte (oder standortlose) auf – sonst würde ihr Standort stillschweigend geändert.
  if (siteId !== null) {
    const foreign = descendants.filter((d) => d.siteId !== siteId).length;
    if (foreign > 0) {
      throw new ConflictError('prefix_site_mismatch', {
        detail: `${cidr} enthält ${foreign} Prefixe mit abweichendem Standort.`,
        details: { cidr, conflicts: foreign },
      });
    }
  }

  const parentId = parent?.id ?? null;
  return {
    parent,
    siteId,
    effectiveCustomerId,
    adopted: descendants.filter((d) => d.parentId === parentId),
  };
}

/**
 * Hängt die bestehenden Prefixe innerhalb des neuen Containers auf ihn um und schreibt je
 * umgehängtem Prefix einen Audit-Eintrag `prefix.reparent`.
 * @returns Anzahl umgehängter Prefixe
 */
export async function adoptDescendants(
  tx: Tx,
  actor: Actor,
  container: { id: number; cidr: string; prefix: IpPrefix },
  placement: Placement,
): Promise<number> {
  if (placement.adopted.length === 0) return 0;
  const moved = await setParent(
    tx,
    placement.adopted.map((d) => d.id),
    container.id,
  );
  await recordReparents(tx, actor, placement.adopted, placement.parent?.id ?? null, container.id);
  return moved;
}

/**
 * Audit-Einträge für umgehängte Prefixe (begrenzt auf {@link REPARENT_AUDIT_LIMIT}). Jeder
 * Eintrag trägt Standort und Mandant des umgehängten Prefix selbst – Grundlage der gefilterten
 * Verlaufsansichten.
 */
export async function recordReparents(
  tx: Tx,
  actor: Actor,
  moved: readonly {
    id: number;
    cidr: string;
    siteId: number | null;
    effectiveCustomerId: number | null;
  }[],
  fromParentId: number | null,
  toParentId: number | null,
): Promise<void> {
  for (const child of moved.slice(0, REPARENT_AUDIT_LIMIT)) {
    await audit.record(tx, actor, {
      action: 'prefix.reparent',
      entityType: 'prefix',
      entityId: child.id,
      entityLabel: child.cidr,
      siteId: child.siteId,
      customerId: child.effectiveCustomerId,
      diff: { parentId: [fromParentId, toParentId] },
    });
  }
}
