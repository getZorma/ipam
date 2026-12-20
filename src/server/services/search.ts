/**
 * Such-Service (AP-15, Plan A §3.5). Die Eingabe wird klassifiziert (`classifySearchInput`, AP-01):
 *
 * - IP-Adresse → Adresszeile + enthaltende Prefixe (Punktabfragen über `containingPrefixes`)
 * - CIDR       → exakter Prefix + enthaltende (Vorfahren) + enthaltene Prefixe
 * - Zahl       → VLAN-ID, Kundennummer
 * - MAC        → Adresszeile
 * - Text       → Hostname, Netzname/CIDR, Kunde, Standort, VLAN, Benutzer; danach Teilstrings
 *
 * Jeder Treffer läuft durch den Sichtbarkeitsfilter seines Objekttyps; Objekttypen ohne Leserecht
 * werden gar nicht abgefragt (Kunden: keine Standorte, VLANs, Benutzer). Kunden erhalten Links
 * ins Portal und keine internen Felder.
 */
import 'server-only';
import { can, requirePermission } from '../authz/can';
import type { Actor } from '../authz/types';
import { visibilityFor } from '../authz/visibility';
import type { SearchHit, SearchQuery, SearchResultDto, SearchService } from '../contracts/search';
import { ipToBuffer } from '../db/binary';
import { readDb } from '../repo/base';
import * as repo from '../repo/search-repo';
import { classifySearchInput } from '@/lib/ip/algorithms';
import { candidateAncestors, containingPrefixes } from '@/lib/ip/core';
import type { IpFamily } from '@/lib/ip/types';

type Kind = SearchResultDto['classification'];

/** Treffer sammeln: eindeutig je Typ und ID, höchstens `limit + 1` (für `truncated`). */
class Hits {
  private readonly items: SearchHit[] = [];
  private readonly seen = new Set<string>();

  constructor(private readonly max: number) {}

  get full(): boolean {
    return this.items.length > this.max;
  }

  /** Restkapazität einschließlich des Überlauf-Treffers. */
  get remaining(): number {
    return Math.max(0, this.max + 1 - this.items.length);
  }

  add(hit: SearchHit): void {
    const key = `${hit.type}:${hit.id}`;
    if (this.full || this.seen.has(key)) return;
    this.seen.add(key);
    this.items.push(hit);
  }

  result(): { hits: SearchHit[]; truncated: boolean } {
    return { hits: this.items.slice(0, this.max), truncated: this.items.length > this.max };
  }
}

function hrefs(actor: Actor) {
  const portal = actor.type === 'customer';
  return {
    address: (row: repo.AddressHitRow) =>
      portal
        ? `/portal/networks/${row.prefixId}?address=${encodeURIComponent(row.addressText)}`
        : `/networks/${row.prefixId}?address=${encodeURIComponent(row.addressText)}`,
    prefix: (row: repo.PrefixHitRow) =>
      portal
        ? row.kind === 'network'
          ? `/portal/networks/${row.id}`
          : '/portal/networks'
        : row.kind === 'network'
          ? `/networks/${row.id}`
          : `/prefixes/${row.id}`,
    customer: (id: number) => (portal ? '/portal' : `/customers/${id}`),
  };
}

export const searchService: SearchService = {
  async search(actor, query: SearchQuery): Promise<SearchResultDto> {
    requirePermission(actor, 'prefix.read');
    const visibility = visibilityFor(actor);
    const db = readDb();
    const link = hrefs(actor);
    const hits = new Hits(query.limit);
    const staff = actor.type === 'staff';
    const may = {
      addresses: can(actor, 'address.read'),
      customers: can(actor, 'customer.read'),
      sites: staff && can(actor, 'site.read'),
      users:
        staff && can(actor, 'user.manage') && actor.grants.some((g) => g.scope.type === 'global'),
    };

    const addAddresses = (rows: repo.AddressHitRow[], matchedField: string) => {
      for (const row of rows) {
        // Gateway-Zeilen tragen den Routernamen als Hostname – für Kunden intern: Sie finden
        // ein Gateway nur über seine Adresse und sehen keinen Zusatz.
        const internal = !staff && row.status === 'gateway';
        if (internal && matchedField !== 'address') continue;
        hits.add({
          type: 'address',
          id: row.id,
          label: row.addressText,
          sublabel: internal ? null : (row.hostname ?? row.description ?? row.mac),
          href: link.address(row),
          matchedField,
        });
      }
    };
    const addPrefixes = (rows: repo.PrefixHitRow[], matchedField: string) => {
      for (const row of rows) {
        hits.add({
          type: row.kind === 'network' ? 'network' : 'container',
          id: row.id,
          label: row.cidr,
          sublabel: row.name ?? row.description,
          href: link.prefix(row),
          matchedField,
        });
      }
    };
    const addCustomers = (rows: repo.CustomerHitRow[], matchedField: string) => {
      for (const row of rows) {
        hits.add({
          type: 'customer',
          id: row.id,
          label: row.name,
          sublabel: row.customerNo,
          href: link.customer(row.id),
          matchedField,
        });
      }
    };
    const addVlans = (rows: repo.VlanHitRow[], matchedField: string) => {
      for (const row of rows) {
        hits.add({
          type: 'vlan',
          id: row.id,
          label: `VLAN ${row.vid} · ${row.name}`,
          sublabel: row.siteCode,
          href: `/vlans?siteId=${row.siteId}`,
          matchedField,
        });
      }
    };

    const input = classifySearchInput(query.q);
    let classification: Kind = input.kind;

    switch (input.kind) {
      case 'address': {
        const { family, value } = input.address;
        if (may.addresses) {
          addAddresses(
            await repo.addressesByValue(
              db,
              visibility,
              family,
              ipToBuffer(family, value),
              hits.remaining,
            ),
            'address',
          );
        }
        addPrefixes(
          await repo.prefixesByCandidates(
            db,
            visibility,
            family,
            containingPrefixes(input.address).map((p) => ({
              start: ipToBuffer(family, p.start),
              prefixLen: p.prefixLen,
            })),
          ),
          'cidr',
        );
        break;
      }

      case 'prefix': {
        const prefix = input.prefix;
        const family: IpFamily = prefix.family;
        // Exakter Prefix und Vorfahren (Punktabfragen), spezifischster zuerst.
        addPrefixes(
          await repo.prefixesByCandidates(
            db,
            visibility,
            family,
            [prefix, ...candidateAncestors(prefix)].map((p) => ({
              start: ipToBuffer(family, p.start),
              prefixLen: p.prefixLen,
            })),
          ),
          'cidr',
        );
        // Enthaltene Prefixe (Bereichsscan mit Limit).
        if (!hits.full) {
          addPrefixes(
            await repo.prefixesWithin(
              db,
              visibility,
              family,
              ipToBuffer(family, prefix.start),
              ipToBuffer(family, prefix.end),
              prefix.prefixLen + 1,
              hits.remaining,
            ),
            'cidr',
          );
        }
        break;
      }

      case 'number': {
        if (may.sites && input.value >= 1 && input.value <= 4094) {
          addVlans(await repo.vlansByVid(db, visibility, input.value, hits.remaining), 'vid');
        }
        if (may.customers && !hits.full) {
          addCustomers(
            await repo.customersByText(
              db,
              visibility,
              String(input.value),
              'contains',
              hits.remaining,
            ),
            'customerNo',
          );
        }
        // Zahlen kommen auch in Hostnamen und Netznamen vor.
        await textSearch(String(input.value));
        break;
      }

      case 'mac': {
        if (may.addresses) {
          addAddresses(await repo.addressesByMac(db, visibility, input.mac, hits.remaining), 'mac');
        }
        // Teil-MACs/Hostnamen wie `aa:bb` werden zusätzlich als Text gesucht.
        if (hits.result().hits.length === 0) {
          classification = 'text';
          await textSearch(query.q);
        }
        break;
      }

      case 'text':
        await textSearch(input.text);
        break;
    }

    async function textSearch(text: string): Promise<void> {
      if (!text) return;
      // 1. Präfix-Suchen auf Indizes.
      if (may.addresses && !hits.full) {
        addAddresses(
          await repo.addressesByHostnamePrefix(db, visibility, text, hits.remaining),
          'hostname',
        );
      }
      if (!hits.full) {
        addPrefixes(await repo.prefixesByNamePrefix(db, visibility, text, hits.remaining), 'name');
      }
      if (may.customers && !hits.full) {
        addCustomers(
          await repo.customersByText(db, visibility, text, 'prefix', hits.remaining),
          'name',
        );
      }
      if (may.sites && !hits.full) {
        for (const row of await repo.sitesByText(db, visibility, text, hits.remaining)) {
          hits.add({
            type: 'site',
            id: row.id,
            label: `${row.code} – ${row.name}`,
            sublabel: null,
            href: `/sites/${row.id}`,
            matchedField: 'name',
          });
        }
      }
      if (may.sites && !hits.full) {
        addVlans(await repo.vlansByText(db, visibility, text, hits.remaining), 'name');
      }
      if (may.users && !hits.full) {
        for (const row of await repo.usersByText(db, visibility, text, hits.remaining)) {
          hits.add({
            type: 'user',
            id: row.id,
            label: row.displayName,
            sublabel: row.email,
            href: `/admin/users/${row.id}`,
            matchedField: 'name',
          });
        }
      }
      // 2. Teilstrings (Tabellenscan, mit Limit).
      if (text.length < 2) return;
      if (may.addresses && !hits.full) {
        addAddresses(
          await repo.addressesByText(db, visibility, text, hits.remaining),
          'description',
        );
      }
      if (!hits.full) {
        addPrefixes(await repo.prefixesByText(db, visibility, text, hits.remaining), 'description');
      }
      if (may.customers && !hits.full) {
        addCustomers(
          await repo.customersByText(db, visibility, text, 'contains', hits.remaining),
          'name',
        );
      }
    }

    return { query: query.q, classification, ...hits.result() };
  },
};
