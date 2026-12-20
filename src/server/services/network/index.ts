/**
 * Netz-Service (AP-08): Netzeinstellungen, Gateways, DNS, DHCP-Bereiche.
 *
 * „Netz bearbeiten“ ist ein eigener Vorgang (A §2.3, Ebene 1): Netzeinstellungen und Gateways
 * schreiben ausschließlich `createNetwork()` und `editNetwork()`. Nur sie öffnen den
 * Trigger-Kontext `@ipam_network_edit` für Gateway-Zeilen; er wird im `finally` wieder
 * geschlossen – auch nach Fehlern.
 *
 * Ablauf `editNetwork` in einer Transaktion: Recht `network.edit` → Netzzeile sperren und
 * `version` vergleichen → Zielzustand validieren (A §1.2) → Gateway-Differenz bilden; ändert
 * sich die Gateway-Liste, zusätzlich Recht `network.gateways` und eine höchstens 15 Minuten
 * alte Anmeldung → Konflikte (belegte Zieladressen) nur mit ausdrücklicher Bestätigung, nie bei
 * Kundenzuweisung → DHCP-Bereiche und DNS ersetzen → Audit mit Vorher/Nachher und Begründung.
 */
import 'server-only';
import { type IpPrefix, parseAddress, parsePrefix } from '@/lib/ip';
import { audit } from '../../audit';
import { requireRecentAuth } from '../../auth/recent-auth';
import { requirePermission } from '../../authz/can';
import type { Actor } from '../../authz/types';
import { type Visibility, systemVisibility, visibilityFor } from '../../authz/visibility';
import {
  type EditNetworkInput,
  type EditNetworkPreviewDto,
  GATEWAY_REAUTH_MINUTES,
  type GatewayConflict,
  type NetworkService,
  type NetworkStaffDto,
  editNetworkInputSchema,
} from '../../contracts/networks';
import { ipToBuffer } from '../../db/binary';
import { withNetworkEditContext } from '../../db/network-edit-context';
import { type Tx, lockAddressSpace } from '../../db/tx';
import {
  ConflictError,
  NotFoundError,
  ReauthRequiredError,
  ValidationError,
  VersionConflictError,
} from '../../errors';
import { findAddressesByValue, findPrefix, findSite, lockPrefix, readDb } from '../../repo/base';
import {
  demoteGateway,
  insertGatewayAddress,
  promoteToGateway,
} from '../../repo/gateway-address-repo';
import {
  type NetworkState,
  deleteGatewayRow,
  insertGatewayRow,
  loadNetworkState,
  replaceDhcpRanges,
  replaceDnsServers,
  saveNetworkSettings,
  updateGatewayRow,
} from '../../repo/network-repo';
import {
  type PrefixFieldUpdate,
  type PrefixRecord,
  findPrefixRecord,
  updatePrefixFields,
} from '../../repo/prefix-repo';
import type { AddressRow, PrefixRow } from '../../repo/rows';
import { computeUsage } from '../prefix/dto';
import { invalid, parseInput, prefixRef, requireRead, rowPrefix, runTx } from '../prefix/shared';
import {
  createNetworkInTx,
  dhcpRangeValues,
  gatewayValues,
  hostnameFromDevice,
  prepareCreateNetwork,
  requireVlanOfSite,
} from './create';
import { currentGateways, toNetworkDto, toNetworkStaffDto } from './dto';
import {
  type CurrentGateway,
  type GatewayDiff,
  type TargetState,
  diffGateways,
  gatewayAuditValue,
  validateTarget,
} from './rules';

/** Vermerk an der Adresszeile eines entfernten Gateways (Modus `reserve`). */
export const FORMER_GATEWAY_NOTE = 'ehem. Gateway';

const notFound = () => new NotFoundError('network');

// --- Laden ------------------------------------------------------------------------------

/** Sichtbares Netz (sonst 404) – Container sind über die Netz-Endpunkte nicht erreichbar. */
async function loadNetwork(
  actor: Actor,
  id: number,
): Promise<{ visibility: Visibility; record: PrefixRecord }> {
  const visibility = visibilityFor(actor);
  const record = await findPrefixRecord(readDb(), visibility, id);
  if (!record || record.row.kind !== 'network') throw notFound();
  return { visibility, record };
}

async function staffResult(tx: Tx, actor: Actor, id: number): Promise<NetworkStaffDto> {
  const record = await findPrefixRecord(tx, systemVisibility('Ergebnis des Schreibzugriffs'), id);
  if (!record) throw notFound();
  return toNetworkStaffDto(actor, visibilityFor(actor), record, await loadNetworkState(tx, id));
}

// --- Plan einer Bearbeitung -------------------------------------------------------------

interface FieldChange {
  field: string;
  before: unknown;
  after: unknown;
}

interface EditPlan {
  state: NetworkState;
  target: TargetState;
  current: CurrentGateway[];
  diff: GatewayDiff;
  /** Alle Konflikte: Regelverstöße und belegte Zieladressen. */
  conflicts: GatewayConflict[];
  /** Konflikte, die `editNetwork` verhindern (nicht bestätigbar oder nicht bestätigt). */
  blocking: GatewayConflict[];
  /** Belegte Adresszeilen, die bestätigt als Gateway übernommen werden. */
  takeovers: Map<bigint, AddressRow>;
  prefixChanges: PrefixFieldUpdate;
  settingsChanged: boolean;
  dnsChanged: boolean;
  dhcpRangesChanged: boolean;
  fields: FieldChange[];
  siteId: number | null;
}

const sameList = (a: readonly unknown[], b: readonly unknown[]) =>
  JSON.stringify(a) === JSON.stringify(b);

const dhcpAuditValue = (range: {
  startText: string;
  endText: string;
  description: string | null;
}) => ({
  start: range.startText,
  end: range.endText,
  description: range.description,
});

/** Standort des Netzes nach der Bearbeitung: Der Standort des Elternprefix wird zwingend geerbt. */
async function resolveSite(
  tx: Tx,
  actor: Actor,
  row: PrefixRow,
  requested: number | null,
): Promise<number | null> {
  const parent = row.parentId
    ? await findPrefix(tx, systemVisibility('Standort des Elternprefix prüfen'), row.parentId)
    : null;
  const parentSiteId = parent?.siteId ?? null;
  const siteId = parentSiteId ?? requested;
  if (parentSiteId !== null && requested !== null && requested !== parentSiteId) {
    // Wer am Standort des Elternprefix nicht schreiben darf, erhält 403 statt Details.
    requirePermission(actor, 'network.edit', {
      siteId: parentSiteId,
      customerId: row.effectiveCustomerId,
    });
    throw new ConflictError('prefix_site_mismatch', {
      detail: `Der Elternprefix ${parent!.cidr} gehört zu einem anderen Standort.`,
      details: { cidr: row.cidr, parent: parent!.cidr },
    });
  }
  if (siteId === row.siteId) return siteId;
  requirePermission(actor, 'network.edit', { siteId, customerId: row.effectiveCustomerId });
  if (siteId !== null && siteId !== parentSiteId) {
    if (!(await findSite(tx, visibilityFor(actor), siteId))) {
      throw invalid('siteId', 'unknown_site', 'Standort nicht gefunden.');
    }
  }
  return siteId;
}

/** Belegte Zieladressen neuer Gateways (A §2.3): Übernahme nur bestätigt, nie bei Kundenzuweisung. */
async function occupancyConflicts(
  tx: Tx,
  row: PrefixRow,
  network: IpPrefix,
  diff: GatewayDiff,
): Promise<{ conflicts: GatewayConflict[]; rows: Map<bigint, AddressRow> }> {
  const inside = diff.added.filter((g) => g.value >= network.start && g.value <= network.end);
  const existing = await findAddressesByValue(
    tx,
    row.id,
    inside.map((g) => ipToBuffer(row.family, g.value)),
  );
  const rows = new Map<bigint, AddressRow>();
  const conflicts: GatewayConflict[] = existing.map((address) => {
    rows.set(parseAddress(address.addressText).value, address);
    const info = { id: address.id, status: address.status, hostname: address.hostname };
    if (address.customerId !== null) {
      return {
        address: address.addressText,
        code: 'customer_assigned',
        existing: info,
        resolvable: false,
      };
    }
    if (address.staffLocked) {
      // Vom Betrieb gesperrte Zeilen werden nicht überschrieben – erst die Sperre aufheben.
      return {
        address: address.addressText,
        code: 'staff_locked',
        existing: info,
        resolvable: false,
      };
    }
    return { address: address.addressText, code: 'occupied', existing: info, resolvable: true };
  });
  return { conflicts, rows };
}

/** Bildet Zielzustand, Differenz und Konflikte – schreibt nichts. */
async function planEdit(
  tx: Tx,
  actor: Actor,
  row: PrefixRow,
  input: EditNetworkInput,
): Promise<EditPlan> {
  const network = rowPrefix(row);
  const state = await loadNetworkState(tx, row.id);
  // Unveränderte Standortangabe ⇒ der Standort bleibt, wie er ist (kein Blick auf die Hierarchie).
  const siteId =
    input.siteId === row.siteId ? row.siteId : await resolveSite(tx, actor, row, input.siteId);

  const target = validateTarget(network, input.settings);
  if (target.issues.length > 0) throw new ValidationError(target.issues);
  await requireVlanOfSite(tx, input.settings.vlanId, siteId);

  const current = currentGateways(state, row.family);
  const diff = diffGateways(current, target.gateways);
  const occupancy = await occupancyConflicts(tx, row, network, diff);
  const conflicts = [...target.conflicts, ...occupancy.conflicts];
  const confirmed = new Set(input.confirmTakeover.map((text) => parseAddress(text).value));
  const isConfirmed = (c: GatewayConflict) =>
    c.resolvable && confirmed.has(parseAddress(c.address).value);
  const takeovers = new Map<bigint, AddressRow>();
  for (const [value, address] of occupancy.rows) {
    if (address.customerId === null && !address.staffLocked && confirmed.has(value)) {
      takeovers.set(value, address);
    }
  }

  const fields: FieldChange[] = [];
  const prefixChanges: PrefixFieldUpdate = {};
  const compare = <K extends 'name' | 'description' | 'status' | 'internalNote'>(key: K) => {
    if (row[key] !== input[key]) {
      fields.push({ field: key, before: row[key], after: input[key] });
      Object.assign(prefixChanges, { [key]: input[key] });
    }
  };
  compare('name');
  compare('description');
  compare('status');
  compare('internalNote');
  if (row.siteId !== siteId) {
    fields.push({ field: 'siteId', before: row.siteId, after: siteId });
    prefixChanges.siteId = siteId;
  }

  const before = {
    vlanId: state.settings?.vlanId ?? null,
    dnsDomain: state.settings?.dnsDomain ?? null,
    dhcpMode: state.settings?.dhcpMode ?? 'none',
    dhcpNote: state.settings?.dhcpNote ?? null,
  };
  let settingsChanged = state.settings === null;
  for (const key of ['vlanId', 'dnsDomain', 'dhcpMode', 'dhcpNote'] as const) {
    if (before[key] !== input.settings[key]) {
      fields.push({ field: key, before: before[key], after: input.settings[key] });
      settingsChanged = true;
    }
  }

  return {
    state,
    target,
    current,
    diff,
    conflicts,
    blocking: conflicts.filter((c) => !isConfirmed(c)),
    takeovers,
    prefixChanges,
    settingsChanged,
    dnsChanged: !sameList(state.dnsServers, input.settings.dnsServers),
    dhcpRangesChanged: !sameList(
      state.dhcpRanges.map(dhcpAuditValue),
      target.dhcpRanges.map(dhcpAuditValue),
    ),
    fields,
    siteId,
  };
}

function isRecentlyAuthenticated(actor: Actor): boolean {
  try {
    requireRecentAuth(actor, GATEWAY_REAUTH_MINUTES);
    return true;
  } catch (error) {
    if (error instanceof ReauthRequiredError) return false;
    throw error;
  }
}

// --- Service ----------------------------------------------------------------------------

export const networkService: NetworkService = {
  async get(actor, id) {
    const { visibility, record } = await loadNetwork(actor, id);
    requireRead(actor, visibility, 'network.read', record.row);
    const db = readDb();
    const state = await loadNetworkState(db, id);
    const usage = (await computeUsage(db, visibility, [record])).get(id);
    return toNetworkDto(actor, visibility, record, state, usage);
  },

  async createNetwork(actor, rawInput) {
    const input = prepareCreateNetwork(actor, rawInput);
    const { family } = parsePrefix(input.cidr);
    return runTx(async (tx) => {
      await lockAddressSpace(tx, family);
      return createNetworkInTx(tx, actor, input);
    });
  },

  async previewEdit(actor, id, rawInput): Promise<EditNetworkPreviewDto> {
    const input = parseInput(editNetworkInputSchema, rawInput);
    const { visibility, record } = await loadNetwork(actor, id);
    requirePermission(actor, 'network.edit', prefixRef(record.row));

    // Reine Lesetransaktion (ohne Sperren): konsistenter Stand für Differenz und Konflikte.
    return runTx(async (tx) => {
      const row = await findPrefix(tx, visibility, id);
      if (!row || row.kind !== 'network') throw notFound();
      const plan = await planEdit(tx, actor, row, input);

      // Die Vorschau scheitert an denselben Stellen wie `editNetwork` – außer an der Anmeldung
      // (`requiresReauth`) und an Konflikten (`conflicts`), die die Prüfseite anzeigt.
      if (row.version !== input.version) throw new VersionConflictError();
      if (plan.diff.changed) {
        requirePermission(actor, 'network.gateways', prefixRef(row));
        requirePermission(actor, 'network.gateways', {
          siteId: plan.siteId,
          customerId: row.effectiveCustomerId,
        });
      }
      const warnings: string[] = [];
      if (plan.target.gateways.length === 0) warnings.push('no_gateway');

      const staffView = (g: CurrentGateway) => ({
        id: g.id,
        addressId: g.addressId,
        sort: g.sort,
        ...gatewayAuditValue(g),
      });
      return {
        fields: plan.fields,
        gateways: [
          ...plan.diff.removed.map((g) => ({
            change: 'removed' as const,
            address: g.address,
            before: staffView(g),
            after: null,
          })),
          ...plan.diff.modified.map(({ before, after }) => ({
            change: 'modified' as const,
            address: after.address,
            before: staffView(before),
            after: gatewayAuditValue(after),
          })),
          ...plan.diff.added.map((g) => ({
            change: 'added' as const,
            address: g.address,
            before: null,
            after: gatewayAuditValue(g),
          })),
        ],
        dhcpRangesChanged: plan.dhcpRangesChanged,
        dnsChanged: plan.dnsChanged,
        gatewaysChanged: plan.diff.changed,
        requiresReauth: plan.diff.changed && !isRecentlyAuthenticated(actor),
        conflicts: plan.conflicts,
        warnings,
        committable: plan.blocking.length === 0,
      };
    });
  },

  async editNetwork(actor, id, rawInput): Promise<NetworkStaffDto> {
    const input = parseInput(editNetworkInputSchema, rawInput);
    const { record: existing } = await loadNetwork(actor, id);
    requirePermission(actor, 'network.edit', prefixRef(existing.row));
    // Ein Standortwechsel betrifft die Hierarchie (Vererbung vom Elternprefix): dann zuerst der
    // Adressraum, danach die Netzzeile (Sperrreihenfolge Adressraum → Netz → Adresse).
    const siteMayChange = existing.row.siteId !== input.siteId;

    return runTx(async (tx) => {
      if (siteMayChange) await lockAddressSpace(tx, existing.row.family);
      const row = await lockPrefix(tx, id);
      if (!row || row.kind !== 'network') throw notFound();
      if (row.version !== input.version) throw new VersionConflictError();
      const resource = prefixRef(row);
      requirePermission(actor, 'network.edit', resource);

      // Der Standort wurde zwischen Vorprüfung und Sperre geändert: ohne Adressraum-Sperre wird
      // die Hierarchie nicht angefasst – der Aufrufer lädt neu.
      if (row.siteId !== input.siteId && !siteMayChange) throw new VersionConflictError();
      const plan = await planEdit(tx, actor, row, input);

      if (plan.diff.changed) {
        // Gateway-Liste ändert sich: eigenes Recht und frische Anmeldung (Gesamtplan §3).
        requirePermission(actor, 'network.gateways', resource);
        requirePermission(actor, 'network.gateways', {
          siteId: plan.siteId,
          customerId: row.effectiveCustomerId,
        });
        requireRecentAuth(actor, GATEWAY_REAUTH_MINUTES);
      }
      if (plan.blocking.length > 0) {
        throw new ConflictError('gateway_conflict', {
          detail: 'Mindestens eine Gateway-Adresse steht im Konflikt.',
          details: { conflicts: plan.conflicts },
        });
      }

      const otherChanges =
        Object.keys(plan.prefixChanges).length > 0 ||
        plan.settingsChanged ||
        plan.dnsChanged ||
        plan.dhcpRangesChanged;
      if (!plan.diff.changed && !otherChanges) return staffResult(tx, actor, id);

      const actorId = actor.userId;
      const takenOver: string[] = [];
      if (plan.diff.changed) {
        await withNetworkEditContext(tx, async () => {
          for (const gateway of plan.diff.removed) {
            await deleteGatewayRow(tx, gateway.id);
            await demoteGateway(
              tx,
              gateway.addressId,
              input.removedGatewayMode,
              FORMER_GATEWAY_NOTE,
              actorId,
            );
          }
          for (const { before, after } of plan.diff.modified) {
            await updateGatewayRow(tx, before.id, gatewayValues(after), actorId);
          }
          for (const gateway of plan.diff.added) {
            const occupied = plan.takeovers.get(gateway.value);
            let addressId: number;
            if (occupied) {
              if (!(await promoteToGateway(tx, occupied, actorId)))
                throw new VersionConflictError();
              addressId = occupied.id;
              takenOver.push(gateway.address);
            } else {
              addressId = await insertGatewayAddress(tx, {
                networkId: id,
                family: row.family,
                address: ipToBuffer(row.family, gateway.value),
                addressText: gateway.address,
                hostname: hostnameFromDevice(gateway.device),
                actorId,
              });
            }
            await insertGatewayRow(tx, id, addressId, gatewayValues(gateway), actorId);
          }
        });
      }

      if (plan.dnsChanged) await replaceDnsServers(tx, id, input.settings.dnsServers);
      if (plan.dhcpRangesChanged) {
        await replaceDhcpRanges(
          tx,
          id,
          dhcpRangeValues(row.family, plan.target.dhcpRanges),
          actorId,
        );
      }
      if (plan.settingsChanged) {
        await saveNetworkSettings(
          tx,
          id,
          plan.state.settings,
          {
            vlanId: input.settings.vlanId,
            dnsDomain: input.settings.dnsDomain,
            dhcpMode: input.settings.dhcpMode,
            dhcpNote: input.settings.dhcpNote,
          },
          actorId,
        );
      }
      // Jede Änderung – auch nur an Gateways, DNS oder DHCP – erhöht `prefix.version`, damit
      // parallele Bearbeiter einen Versionskonflikt erhalten.
      if (!(await updatePrefixFields(tx, id, row.version, plan.prefixChanges, actorId))) {
        throw new VersionConflictError();
      }

      const context = { siteId: plan.siteId, customerId: row.effectiveCustomerId };
      if (otherChanges) {
        const diff: Record<string, unknown> = {};
        for (const change of plan.fields) diff[change.field] = [change.before, change.after];
        if (plan.dnsChanged) diff.dnsServers = [plan.state.dnsServers, input.settings.dnsServers];
        if (plan.dhcpRangesChanged) {
          diff.dhcpRanges = [
            plan.state.dhcpRanges.map(dhcpAuditValue),
            plan.target.dhcpRanges.map(dhcpAuditValue),
          ];
        }
        await audit.record(tx, actor, {
          action: 'network.update',
          entityType: 'network',
          entityId: id,
          entityLabel: row.cidr,
          ...context,
          reason: input.reason,
          diff,
        });
      }
      if (plan.diff.changed) {
        await audit.record(tx, actor, {
          action: 'network.gateways.update',
          entityType: 'network',
          entityId: id,
          entityLabel: row.cidr,
          ...context,
          reason: input.reason,
          diff: {
            gateways: [
              plan.current.map(gatewayAuditValue),
              plan.target.gateways.map(gatewayAuditValue),
            ],
            ...(plan.diff.removed.length > 0
              ? {
                  removed: plan.diff.removed.map((g) => g.address),
                  removedGatewayMode: input.removedGatewayMode,
                }
              : {}),
            ...(takenOver.length > 0 ? { takenOver } : {}),
          },
        });
      }
      return staffResult(tx, actor, id);
    });
  },
};
