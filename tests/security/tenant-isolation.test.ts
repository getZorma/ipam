/**
 * Mandantentrennung über ALLE API-Routen (AP-17, Plan B §4.2 „Canary-Test“).
 *
 * Kunde A (Admin, Benutzer, Leser – jeweils mit echter Session) greift auf jede Objekt-ID von
 * Kunde B und auf interne Objekte zu: über den Pfad, über Query-Parameter und über IDs im Body.
 * Erwartet wird durchgehend 404 (bzw. 403, wenn der Rolle das Recht ganz fehlt), nie eine
 * Antwort mit fremden Daten – und am Ende ist keine fremde Zeile verändert.
 *
 * Die Suite ist an `API_ROUTES` gekoppelt: Eine neue Route, die Kunden erreichen können, braucht
 * hier einen Eintrag in `PROBES`, sonst schlägt der Vollständigkeitstest fehl.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { can } from '@/server/authz/can';
import { API_ROUTES, type ApiRouteDef } from '@/server/contracts/api-routes';
import { customerActor } from '@tests/factories';
import { type CallOptions, type Subject, api } from './support/harness';
import {
  FOREIGN_MARKERS,
  MARK_B,
  MARK_INTERNAL,
  type World,
  addressRow,
  createWorld,
  customerASubjects,
  findLeaks,
  snapshotForeignState,
} from './support/world';

vi.mock('next/headers', async () =>
  (await import('../integration/auth/support')).nextHeadersMock(),
);

let world: World;
let foreignBefore: string;
/** Import-Jobs anderer Benutzer (Kunde B, Betreiber). */
let foreignJobs: { label: string; id: number }[] = [];

type IdKind = 'customer' | 'prefix' | 'network' | 'address' | 'importJob' | 'none';

interface Target {
  label: string;
  id: number;
  /** Freie Adresse im Netz (für Anlegen). */
  freeAddress?: string;
}

interface ProbeContext {
  world: World;
  target: Target;
}

interface Probe {
  /** Welche Art Objekt `[id]` benennt; `none` = kein Objekt (Liste, Dokument, fester Wert). */
  idKind: IdKind;
  /** Fester Wert für `[id]`, wenn es kein Objekt ist (z. B. `addresses.csv`). */
  fixedId?: string;
  options?: (ctx: ProbeContext) => Promise<CallOptions> | CallOptions;
}

const key = (route: Pick<ApiRouteDef, 'method' | 'path'>) => `${route.method} ${route.path}`;

async function versionOf(addressId: number): Promise<number> {
  return (await addressRow(addressId))!.version;
}

function csvForm(csv: string, fields: Record<string, string> = {}): FormData {
  const form = new FormData();
  form.set('file', new File([csv], 'import.csv', { type: 'text/csv' }));
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return form;
}

/**
 * Je Route, die Kunden erreichen können: wie ein gültiger Request aussieht. Gültig heißt: Am
 * eigenen Objekt gelingt derselbe Aufruf (Kontrolltest) – eine Ablehnung am fremden Objekt
 * liegt also an der Mandantentrennung und nicht an einem Eingabefehler.
 */
const PROBES: Record<string, Probe> = {
  'GET /v1/customers': { idKind: 'none' },
  'GET /v1/customers/[id]': { idKind: 'customer' },
  'GET /v1/customers/[id]/assignments': { idKind: 'customer' },
  'GET /v1/customers/[id]/history': { idKind: 'customer' },
  'GET /v1/customers/[id]/users': { idKind: 'customer' },
  'POST /v1/customers/[id]/users': {
    idKind: 'customer',
    options: ({ target }) => ({
      body: {
        email: `neu-${target.id}-${Date.now()}@alpha.example.test`,
        displayName: 'Neuer Benutzer',
        role: 'customer_user',
      },
    }),
  },
  'GET /v1/stats/customers/[id]': { idKind: 'customer' },

  'GET /v1/prefixes': { idKind: 'none' },
  'GET /v1/prefixes/[id]': { idKind: 'prefix' },
  'GET /v1/prefixes/[id]/children': { idKind: 'prefix' },
  'GET /v1/prefixes/[id]/usage': { idKind: 'prefix' },
  'GET /v1/prefixes/[id]/history': { idKind: 'prefix' },

  'GET /v1/networks/[id]': { idKind: 'network' },
  'GET /v1/networks/[id]/history': { idKind: 'network' },
  'GET /v1/networks/[id]/addresses': { idKind: 'network' },
  'POST /v1/networks/[id]/addresses': {
    idKind: 'network',
    options: ({ target }) => ({
      body: { address: target.freeAddress, hostname: 'neu.example.test' },
    }),
  },
  'GET /v1/networks/[id]/addresses/next-free': { idKind: 'network' },
  'POST /v1/networks/[id]/addresses/allocate': {
    idKind: 'network',
    options: () => ({ body: { count: 1, hostname: 'alloc.example.test' } }),
  },

  'GET /v1/addresses': { idKind: 'none' },
  'GET /v1/addresses/[id]': { idKind: 'address' },
  'GET /v1/addresses/[id]/history': { idKind: 'address' },
  'PATCH /v1/addresses/[id]': {
    idKind: 'address',
    options: async ({ target }) => ({
      body: { version: await versionOf(target.id), description: 'geändert von Kunde A' },
    }),
  },
  'DELETE /v1/addresses/[id]': {
    idKind: 'address',
    options: async ({ target }) => ({ body: { version: await versionOf(target.id) } }),
  },
  'POST /v1/addresses/bulk': {
    idKind: 'none',
    options: () => ({ body: { action: 'update', ids: [0], patch: { description: 'x' } } }),
  },

  'GET /v1/me': { idKind: 'none' },
  'GET /v1/search': { idKind: 'none', options: () => ({ query: { q: MARK_B } }) },
  'GET /v1/stats/overview': { idKind: 'none' },
  'GET /v1/openapi.json': { idKind: 'none' },

  'GET /v1/export/[id]': { idKind: 'none', fixedId: 'addresses.csv' },
  'POST /v1/import/[id]': {
    idKind: 'none',
    fixedId: 'addresses',
    options: () => ({ form: csvForm('address;hostname\n10.10.1.77;import.alpha.example.test\n') }),
  },
  'GET /v1/import/[id]': { idKind: 'importJob' },
  'POST /v1/import/[id]/commit': {
    idKind: 'importJob',
    options: () => ({ body: { skipInvalid: true } }),
  },
};

/** Routen, die Kundenakteure überhaupt erreichen können (alles außer `audience: 'staff'`). */
const customerRoutes = API_ROUTES.filter(
  (route) => route.permission !== 'public' && route.audience !== 'staff',
);

function foreignTargets(kind: IdKind): Target[] {
  switch (kind) {
    case 'customer':
      return [{ label: 'Kunde B', id: world.customerB.id }];
    case 'prefix':
      return [
        { label: 'Netz von B', id: world.netB.id },
        { label: 'IPv6-Netz von B', id: world.netB6.id },
        { label: 'internes Netz', id: world.netInternal.id },
        { label: 'Container (intern)', id: world.root4.id },
      ];
    case 'network':
      return [
        { label: 'Netz von B', id: world.netB.id, freeAddress: '10.66.2.200' },
        { label: 'IPv6-Netz von B', id: world.netB6.id, freeAddress: '2001:db8:b::200' },
        { label: 'internes Netz', id: world.netInternal.id, freeAddress: '10.88.4.200' },
      ];
    case 'address':
      return [
        { label: 'Adresse im Netz von B', id: world.addressB.id },
        { label: 'Einzel-IP von B im geteilten Netz', id: world.sharedB.id },
        { label: 'interne Adresse im geteilten Netz', id: world.sharedInternal.id },
        { label: 'Adresse im internen Netz', id: world.internalAddress.id },
        { label: 'Gateway von B', id: world.gatewayB.addressId },
      ];
    case 'importJob':
      return foreignJobs;
    case 'none':
      return [];
  }
}

function ownTarget(kind: IdKind, disposableAddressId?: number): Target | null {
  switch (kind) {
    case 'customer':
      return { label: 'Kunde A', id: world.customerA.id };
    case 'prefix':
      return { label: 'Netz von A', id: world.netA.id };
    case 'network':
      return { label: 'Netz von A', id: world.netA.id, freeAddress: '10.10.1.201' };
    case 'address':
      return { label: 'Adresse von A', id: disposableAddressId ?? world.addressA.id };
    default:
      return null;
  }
}

const pathFor = (route: ApiRouteDef, id: string | number | null) =>
  id === null ? route.path : route.path.replace('[id]', String(id));

/** Hat die Rolle das Recht der Route überhaupt (Grobprüfung)? Sonst ist 403 die richtige Antwort. */
function passesEntrypoint(route: ApiRouteDef, subject: Subject): boolean {
  if (route.permission === null || route.permission === 'public') return true;
  const actor = customerActor(
    subject.role as 'customer_admin' | 'customer_user' | 'readonly',
    subject.customerId!,
  );
  const permissions = typeof route.permission === 'string' ? [route.permission] : route.permission;
  return permissions.some((permission) => can(actor, permission));
}

beforeAll(async () => {
  world = await createWorld();
  const { sa, bAdmin } = world.subjects;

  // Audit-Einträge mit Betreiber-Akteur an Objekten beider Kunden (für die Verlaufs-Endpunkte).
  for (const address of [world.addressA, world.addressB, world.sharedA]) {
    const res = await api(sa, 'PATCH', `/v1/addresses/${address.id}`, {
      body: {
        version: address.version,
        description: `${address.description ?? 'Notiz'} (gepflegt)`,
      },
    });
    expect(res.status, res.text).toBe(200);
  }

  // Import-Jobs anderer Benutzer.
  const jobB = await api(bAdmin, 'POST', '/v1/import/addresses', {
    form: csvForm(`address;hostname\n10.66.2.50;import.${MARK_B}.example.test\n`),
  });
  expect(jobB.status, jobB.text).toBe(201);
  const jobStaff = await api(sa, 'POST', '/v1/import/addresses', {
    form: csvForm(
      `address;hostname;internal_note\n10.88.4.50;import-${MARK_INTERNAL};${MARK_INTERNAL}\n`,
    ),
  });
  expect(jobStaff.status, jobStaff.text).toBe(201);
  foreignJobs = [
    { label: 'Import-Job von Kunde B', id: (jobB.json as { id: number }).id },
    { label: 'Import-Job eines Betreibers', id: (jobStaff.json as { id: number }).id },
  ];

  foreignBefore = await snapshotForeignState(world);
});

describe('Abdeckung', () => {
  it('jede für Kunden erreichbare Route hat einen Eintrag in PROBES', () => {
    const missing = customerRoutes.map(key).filter((k) => !(k in PROBES));
    expect(missing).toEqual([]);
    const stale = Object.keys(PROBES).filter((k) => !customerRoutes.some((r) => key(r) === k));
    expect(stale).toEqual([]);
  });

  it('jede Route mit [id] benennt ein Objekt oder einen festen Wert', () => {
    for (const route of customerRoutes) {
      const probe = PROBES[key(route)]!;
      if (route.path.includes('[id]')) {
        expect(probe.idKind !== 'none' || probe.fixedId !== undefined, key(route)).toBe(true);
      }
    }
  });
});

describe('Kontrolle: derselbe Aufruf am eigenen Objekt gelingt (Kunde-Admin von A)', () => {
  const withObject = customerRoutes.filter((route) => {
    const kind = PROBES[key(route)]?.idKind;
    return kind && kind !== 'none' && kind !== 'importJob';
  });

  it.each(withObject.map((route) => [key(route), route] as const))('%s', async (_name, route) => {
    const probe = PROBES[key(route)]!;
    // Schreibende Adress-Aufrufe bekommen eine eigene Wegwerf-Adresse.
    let disposable: number | undefined;
    if (probe.idKind === 'address' && route.method !== 'GET') {
      const created = await api(
        world.subjects.aAdmin,
        'POST',
        `/v1/networks/${world.netA.id}/addresses/allocate`,
        {
          body: { count: 1, hostname: 'wegwerf.alpha.example.test' },
        },
      );
      expect(created.status, created.text).toBeLessThan(300);
      disposable = (created.json as { items: { id: number }[] }).items[0]!.id;
    }
    const target = ownTarget(probe.idKind, disposable)!;
    const options = (await probe.options?.({ world, target })) ?? {};
    const res = await api(world.subjects.aAdmin, route.method, pathFor(route, target.id), options);
    expect(res.status, `${key(route)} → ${res.text.slice(0, 300)}`).toBeGreaterThanOrEqual(200);
    expect(res.status, `${key(route)} → ${res.text.slice(0, 300)}`).toBeLessThan(300);
    expect(findLeaks(res.text), `Leck in ${key(route)}`).toEqual([]);
  });
});

describe('Kunde A gegen alle Objekt-IDs von Kunde B und interne Objekte', () => {
  const cases = customerRoutes
    .filter((route) => {
      const kind = PROBES[key(route)]?.idKind;
      return kind !== undefined && kind !== 'none';
    })
    .map((route) => [key(route), route] as const);

  describe.each(cases)('%s', (_name, route) => {
    it('404 bzw. 403 für jede Kundenrolle und jedes fremde Objekt – ohne fremde Daten', async () => {
      const probe = PROBES[key(route)]!;
      const targets = foreignTargets(probe.idKind);
      expect(targets.length).toBeGreaterThan(0);
      for (const subject of customerASubjects(world)) {
        for (const target of targets) {
          const options = (await probe.options?.({ world, target })) ?? {};
          const res = await api(subject, route.method, pathFor(route, target.id), options);
          const where = `${subject.label} → ${target.label}: ${res.status} ${res.text.slice(0, 200)}`;
          expect([403, 404], where).toContain(res.status);
          expect(findLeaks(res.text), where).toEqual([]);
        }
      }
    });

    it('kein Existenz-Orakel: mit dem Recht der Route ist die Antwort 404, nicht 403', async () => {
      const probe = PROBES[key(route)]!;
      for (const subject of customerASubjects(world)) {
        if (!passesEntrypoint(route, subject)) continue;
        for (const target of foreignTargets(probe.idKind)) {
          const options = (await probe.options?.({ world, target })) ?? {};
          const res = await api(subject, route.method, pathFor(route, target.id), options);
          expect(res.status, `${subject.label} → ${target.label}: ${res.text.slice(0, 200)}`).toBe(
            404,
          );
          // Dieselbe Antwort wie für eine ID, die es nicht gibt.
          const unknown = await api(subject, route.method, pathFor(route, 987_654_321), options);
          expect(unknown.status).toBe(404);
          expect(res.code).toBe(unknown.code);
        }
      }
    });
  });
});

describe('IDs im Body und in Query-Parametern (IDOR)', () => {
  it('Bulk-Pflege mit fremden Adress-IDs: abgelehnt, nichts geändert', async () => {
    const foreignIds = foreignTargets('address').map((t) => t.id);
    for (const subject of [world.subjects.aAdmin, world.subjects.aUser]) {
      for (const body of [
        { action: 'update', ids: foreignIds, patch: { description: 'übernommen' } },
        { action: 'release', ids: foreignIds },
        // Eigene und fremde gemischt: Die fremde ID darf den Vorgang nicht teilweise durchlassen.
        {
          action: 'update',
          ids: [world.sharedA.id, world.sharedB.id],
          patch: { description: 'gemischt' },
        },
      ]) {
        const res = await api(subject, 'POST', '/v1/addresses/bulk', { body });
        expect([403, 404], `${subject.label}: ${res.status} ${res.text}`).toContain(res.status);
        expect(findLeaks(res.text)).toEqual([]);
      }
    }
    expect((await addressRow(world.sharedA.id))!.description).not.toBe('gemischt');
  });

  it('Adressimport: fremdes Netz als Ziel bzw. fremde Adressen in der Datei', async () => {
    const { aAdmin } = world.subjects;
    const fixed = await api(aAdmin, 'POST', '/v1/import/addresses', {
      form: csvForm('address;hostname\n10.66.2.60;evil.example.test\n', {
        networkId: String(world.netB.id),
      }),
    });
    expect([403, 404], fixed.text).toContain(fixed.status);

    // Ohne festes Netz: Zeilen in fremden Netzen sind Fehlerzeilen, die Übernahme schreibt nichts.
    const loose = await api(aAdmin, 'POST', '/v1/import/addresses', {
      form: csvForm(
        [
          'address;hostname',
          '10.66.2.61;evil1.example.test',
          '10.88.4.61;evil2.example.test',
          '10.66.2.10;evil3.example.test',
          '10.77.3.20;evil4.example.test',
          '10.77.3.30;evil5.example.test',
        ].join('\n'),
        { updateExisting: 'true' },
      ),
    });
    expect(loose.status, loose.text).toBe(201);
    const job = loose.json as { id: number; stats: { ok: number }; report: unknown[] };
    expect(job.stats.ok).toBe(0);
    expect(findLeaks(loose.text, [MARK_B, MARK_INTERNAL])).toEqual([]);
    const commit = await api(aAdmin, 'POST', `/v1/import/${job.id}/commit`, {
      body: { skipInvalid: true },
    });
    expect(findLeaks(commit.text, [MARK_B, MARK_INTERNAL])).toEqual([]);
  });

  it('Kundenbenutzer anlegen: `customerId` im Body führt nicht zum fremden Kunden', async () => {
    const { aAdmin } = world.subjects;
    const res = await api(aAdmin, 'POST', `/v1/customers/${world.customerA.id}/users`, {
      body: {
        customerId: world.customerB.id,
        email: 'umweg@alpha.example.test',
        displayName: 'Umweg',
        role: 'customer_admin',
      },
    });
    expect([400, 403, 404, 422], res.text).toContain(res.status);
  });

  const listProbes: [string, string, CallOptions['query']][] = [];
  const addList = (path: string, query: CallOptions['query'] = {}) =>
    listProbes.push([
      `${path}?${new URLSearchParams(query as Record<string, string>)}`,
      path,
      query,
    ]);

  // Platzhalter `B`, `NETB` … werden im Test durch die IDs der Testwelt ersetzt.
  addList('/v1/prefixes');
  addList('/v1/prefixes', { customerId: 'B' });
  addList('/v1/prefixes', { parentId: 'NETB' });
  addList('/v1/prefixes', { parentId: 'ROOT4' });
  addList('/v1/prefixes', { parentId: 'root' });
  addList('/v1/prefixes', { siteId: 'SITEB' });
  addList('/v1/prefixes', { q: MARK_B });
  addList('/v1/prefixes', { q: MARK_INTERNAL });
  addList('/v1/prefixes', { contains: '10.66.2.10' });
  addList('/v1/prefixes', { within: '10.66.2.0/24' });
  addList('/v1/prefixes', { within: '10.0.0.0/8', withUsage: 'true' });
  addList('/v1/prefixes', { kind: 'container' });
  addList('/v1/addresses');
  addList('/v1/addresses', { customerId: 'B' });
  addList('/v1/addresses', { q: MARK_B });
  addList('/v1/addresses', { q: MARK_INTERNAL });
  addList('/v1/addresses', { q: '10.66.2' });
  addList('/v1/addresses', { siteId: 'SITEB' });
  addList('/v1/addresses', { status: 'gateway' });
  addList('/v1/customers');
  addList('/v1/customers', { q: MARK_B });
  addList('/v1/search', { q: MARK_B });
  addList('/v1/search', { q: MARK_INTERNAL });
  addList('/v1/search', { q: '10.66.2.10' });
  addList('/v1/search', { q: '10.66.2.0/24' });
  addList('/v1/search', { q: '10.77.3' });
  addList('/v1/search', { q: 'beta' });
  addList('/v1/search', { q: '666' });
  addList('/v1/search', { q: 'BER1' });
  addList('/v1/stats/overview');
  addList('/v1/me');
  for (const kind of ['prefixes', 'addresses', 'customers', 'assignments']) {
    addList(`/v1/export/${kind}.csv`);
    addList(`/v1/export/${kind}.csv`, { customerId: 'B' });
    addList(`/v1/export/${kind}.csv`, { prefixId: 'NETB' });
    addList(`/v1/export/${kind}.csv`, { siteId: 'SITEB' });
    addList(`/v1/export/${kind}.csv`, { q: MARK_B });
  }
  // Eigene Objekte: sichtbar, aber ohne interne Felder und ohne Nachbarn.
  addList('/v1/customers/A');
  addList('/v1/customers/A/assignments');
  addList('/v1/customers/A/history');
  addList('/v1/stats/customers/A');
  addList('/v1/prefixes/NETA');
  addList('/v1/prefixes/NETA/children');
  addList('/v1/prefixes/NETA/usage');
  addList('/v1/prefixes/NETA/history');
  addList('/v1/networks/NETA');
  addList('/v1/networks/NETA/history');
  addList('/v1/networks/NETA/addresses');
  addList('/v1/networks/NETA/addresses', { view: 'table' });
  addList('/v1/networks/NETA/addresses', { q: MARK_INTERNAL });
  addList('/v1/addresses/ADDRA');
  addList('/v1/addresses/ADDRA/history');
  addList('/v1/addresses/SHAREDA');
  addList('/v1/addresses/SHAREDA/history');
  // Geteiltes Netz: CIDR, Gateways und die eigene Einzel-IP – keine fremden Adressen.
  addList('/v1/prefixes/SHARED');
  addList('/v1/prefixes/SHARED/children');
  addList('/v1/prefixes/SHARED/usage');
  addList('/v1/prefixes/SHARED/history');
  addList('/v1/networks/SHARED');
  addList('/v1/networks/SHARED/history');
  addList('/v1/networks/SHARED/addresses');
  addList('/v1/networks/SHARED/addresses', { view: 'table' });
  addList('/v1/networks/SHARED/addresses/next-free');

  function fill(value: string): string {
    const ids: Record<string, number> = {
      SHAREDA: world.sharedA.id,
      SHARED: world.netShared.id,
      SITEB: world.siteB.id,
      ROOT4: world.root4.id,
      ADDRA: world.addressA.id,
      NETA: world.netA.id,
      NETB: world.netB.id,
      A: world.customerA.id,
      B: world.customerB.id,
    };
    return value
      .split('/')
      .map((segment) => (segment in ids ? String(ids[segment]) : segment))
      .join('/');
  }

  it.each(listProbes)(
    'GET %s: keine fremden oder internen Werte für Kunde A',
    async (_name, path, query) => {
      for (const subject of customerASubjects(world)) {
        const filled = Object.fromEntries(
          Object.entries(query ?? {}).map(([k, v]) => [k, fill(String(v))]),
        );
        const res = await api(subject, 'GET', fill(path), { query: filled });
        const where = `${subject.label}: ${res.status}`;
        expect(res.status, `${where} ${res.text.slice(0, 300)}`).toBeLessThan(500);
        // Die Suche wiederholt den Suchbegriff (`query`) – geprüft werden die Treffer.
        const scanned = path === '/v1/search' ? JSON.stringify(hitsOf(res.json)) : res.text;
        const leaks = findLeaks(scanned, FOREIGN_MARKERS);
        expect(leaks, `${where} ${excerpt(res.text, leaks[0])}`).toEqual([]);
      }
    },
  );

  it('die Listen sind nicht leer: Kunde A sieht seine eigenen Daten', async () => {
    const { aUser } = world.subjects;
    const prefixes = await api(aUser, 'GET', '/v1/prefixes');
    expect(prefixes.text).toContain('10.10.1.0/24');
    expect(prefixes.text).toContain('2001:db8:a::/64');
    const addresses = await api(aUser, 'GET', '/v1/addresses');
    expect(addresses.text).toContain('web.alpha.example.test');
    expect(addresses.text).toContain('10.77.3.10');
    const search = await api(aUser, 'GET', '/v1/search', { query: { q: 'alpha' } });
    expect(search.text).toContain('alpha');
    const csv = await api(aUser, 'GET', '/v1/export/addresses.csv');
    expect(csv.status).toBe(200);
    expect(csv.text).toContain('10.10.1.10');
    const shared = await api(aUser, 'GET', `/v1/networks/${world.netShared.id}/addresses`);
    expect(shared.status).toBe(200);
    expect(shared.text).toContain('10.77.3.10');
    // Kontrolle der Kanarienwerte: Ein Betreiber sieht sie an denselben Endpunkten.
    const staff = await api(world.subjects.ro, 'GET', '/v1/prefixes');
    expect(findLeaks(staff.text)).toEqual(expect.arrayContaining([MARK_B, MARK_INTERNAL]));
    const staffCsv = await api(world.subjects.ro, 'GET', '/v1/export/addresses.csv');
    expect(findLeaks(staffCsv.text)).toEqual(expect.arrayContaining([MARK_B, '10.66.2.']));
  });
});

describe('Endpunkte der Zielgruppe „staff“', () => {
  const staffRoutes = API_ROUTES.filter((route) => route.audience === 'staff');

  it.each(staffRoutes.map((route) => [key(route), route] as const))(
    '%s: 403 für jede Kundenrolle – auch mit gültiger eigener oder fremder ID',
    async (_name, route) => {
      for (const subject of customerASubjects(world)) {
        for (const id of [world.netA.id, world.netB.id, world.customerA.id]) {
          const res = await api(subject, route.method, pathFor(route, id), {
            body: route.method === 'GET' ? undefined : {},
          });
          expect(res.status, `${subject.label}: ${res.text.slice(0, 200)}`).toBe(403);
          expect(findLeaks(res.text)).toEqual([]);
        }
      }
    },
  );
});

describe('Nachher', () => {
  it('keine fremde Zeile wurde verändert', async () => {
    expect(await snapshotForeignState(world)).toBe(foreignBefore);
  });
});

function hitsOf(json: unknown): unknown {
  return json && typeof json === 'object' && 'hits' in json ? json.hits : json;
}

function excerpt(text: string, marker: string | undefined): string {
  if (!marker) return '';
  const at = text.toLowerCase().indexOf(marker.toLowerCase());
  return `…${text.slice(Math.max(0, at - 160), at + 80)}…`;
}
