/**
 * Gateway-Schutz über ALLE Schreibpfade (AP-17, Gesamtplan §1: „vierfach geschützt“).
 *
 * Gateways ändert ausschließlich „Netz bearbeiten“ (`networkService.editNetwork()`), mit Recht
 * `network.gateways`, Pflichtbegründung und frischer Anmeldung. Jeder andere Weg – Adresspflege
 * per API, Server Action, Bulk, Zuweisung, CSV-Import, direktes SQL – lehnt Gateway-Zeilen ab,
 * auch für Superadmin. Am Ende ist keine Gateway-Zeile verändert außer durch den einen
 * erlaubten Vorgang.
 */
import { eq, sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import { auditLog, ipAddresses } from '@/server/db/schema';
import { wrapperMeta } from '@/server/http/wrappers';
import {
  type AnyAction,
  type Subject,
  action,
  actionCode,
  ageReauth,
  api,
  createSubject,
  refreshReauth,
  withBearer,
} from './support/harness';
import { type World, addressRow, createWorld, prefixRow, snapshotGateways } from './support/world';

vi.mock('next/headers', async () =>
  (await import('../integration/auth/support')).nextHeadersMock(),
);

let world: World;
let before: string;
let naSiteB: Subject;
let staffActions: Record<string, AnyAction>;
let portalActions: Record<string, AnyAction>;
let editActions: Record<string, AnyAction>;

function csvForm(csv: string, fields: Record<string, string> = {}): FormData {
  const form = new FormData();
  form.set('file', new File([csv], 'import.csv', { type: 'text/csv' }));
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return form;
}

interface NetworkJson {
  prefix: {
    version: number;
    name: string | null;
    description: string | null;
    status: string;
    internalNote: string | null;
    site: { id: number } | null;
  };
  vlan: { id: number } | null;
  dnsDomain: string | null;
  dnsServers: string[];
  dhcpMode: string;
  dhcpNote: string | null;
  dhcpRanges: { start: string; end: string; description: string | null }[];
  gateways: {
    address: string;
    role: string;
    groupNo: number | null;
    priority: number | null;
    device: string | null;
    isDefaultRoute: boolean;
    note: string | null;
  }[];
}

/** Aktueller Zustand eines Netzes als vollständige Eingabe für „Netz bearbeiten“. */
async function currentInput(networkId: number, reason: string | undefined) {
  const res = await api(world.subjects.sa, 'GET', `/v1/networks/${networkId}`);
  expect(res.status, res.text).toBe(200);
  const net = res.json as NetworkJson;
  return {
    version: net.prefix.version,
    name: net.prefix.name,
    description: net.prefix.description,
    siteId: net.prefix.site?.id ?? null,
    status: net.prefix.status,
    internalNote: net.prefix.internalNote,
    ...(reason === undefined ? {} : { reason }),
    settings: {
      vlanId: net.vlan?.id ?? null,
      dnsDomain: net.dnsDomain,
      dnsServers: net.dnsServers,
      dhcpMode: net.dhcpMode,
      dhcpNote: net.dhcpNote,
      dhcpRanges: net.dhcpRanges.map(({ start, end, description }) => ({
        start,
        end,
        description,
      })),
      gateways: net.gateways.map(
        ({ address, role, groupNo, priority, device, isDefaultRoute, note }) => ({
          address,
          role,
          groupNo,
          priority,
          device,
          isDefaultRoute,
          note,
        }),
      ),
    },
  };
}

beforeAll(async () => {
  world = await createWorld();
  naSiteB = await createSubject({ label: 'NA@BER1', role: 'netadmin', siteId: world.siteB.id });
  staffActions = (await import('@/app/(staff)/networks/[id]/actions')) as never;
  portalActions = (await import('@/app/(portal)/portal/_actions/address-actions')) as never;
  editActions = (await import('@/app/(staff)/networks/[id]/edit/actions')) as never;
  before = await snapshotGateways();
});

/** Betreiber mit Schreibrecht auf Adressen – der Gateway-Schutz gilt trotzdem. */
const writers = () => [world.subjects.sa, world.subjects.na, world.subjects.op];

describe('Adresspflege lehnt Gateway-Zeilen ab – auch für Superadmin', () => {
  it('API: PATCH und DELETE ⇒ 409 gateway_protected', async () => {
    for (const subject of writers()) {
      for (const gateway of [world.gatewayA, world.gatewayAVrrp, world.gatewayShared]) {
        const row = (await addressRow(gateway.addressId))!;
        for (const patch of [
          { hostname: 'gw-neu.example.test' },
          { description: 'x' },
          { status: 'assigned' },
          { status: 'reserved' },
          { staffLocked: true },
          { internalNote: 'x' },
          { mac: '02:00:00:00:00:01' },
          {},
        ]) {
          const res = await api(subject, 'PATCH', `/v1/addresses/${gateway.addressId}`, {
            body: { version: row.version, ...patch },
          });
          expect(res.status, `${subject.label} ${JSON.stringify(patch)}: ${res.text}`).toBe(409);
          expect(res.code).toBe('gateway_protected');
        }
        const del = await api(subject, 'DELETE', `/v1/addresses/${gateway.addressId}`, {
          body: { version: row.version },
        });
        expect(del.status, `${subject.label}: ${del.text}`).toBe(409);
        expect(del.code).toBe('gateway_protected');
      }
    }
  });

  it('Kunden am eigenen Netz: ebenfalls 409 (das Gateway ist sichtbar, aber gesperrt)', async () => {
    for (const subject of [world.subjects.aAdmin, world.subjects.aUser]) {
      const row = (await addressRow(world.gatewayA.addressId))!;
      const patch = await api(subject, 'PATCH', `/v1/addresses/${row.id}`, {
        body: { version: row.version, hostname: 'gw.alpha.example.test' },
      });
      expect(patch.status, patch.text).toBe(409);
      expect(patch.code).toBe('gateway_protected');
      const del = await api(subject, 'DELETE', `/v1/addresses/${row.id}`, {
        body: { version: row.version },
      });
      expect(del.code).toBe('gateway_protected');
    }
  });

  it('API: Bulk-Pflege – ein Gateway in der Auswahl verwirft den ganzen Vorgang', async () => {
    for (const subject of [...writers(), world.subjects.aAdmin]) {
      const lockedBefore = (await addressRow(world.addressA.id))!;
      for (const body of [
        { action: 'update', ids: [world.gatewayA.addressId], patch: { description: 'bulk' } },
        { action: 'release', ids: [world.gatewayA.addressId] },
        {
          action: 'update',
          ids: [world.addressA.id, world.gatewayA.addressId],
          patch: { description: 'bulk gemischt' },
        },
        { action: 'release', ids: [world.addressA.id, world.gatewayAVrrp.addressId] },
      ]) {
        const res = await api(subject, 'POST', '/v1/addresses/bulk', { body });
        expect(res.status, `${subject.label}: ${res.text}`).toBe(409);
        expect(res.code).toBe('gateway_protected');
      }
      // Keine Teilwirkung auf die normale Adresse derselben Auswahl.
      expect(await addressRow(world.addressA.id)).toEqual(lockedBefore);
    }
  });

  it('API: Gateway-Adresse anlegen/überschreiben, Status „gateway“ setzen', async () => {
    for (const subject of writers()) {
      const taken = await api(subject, 'POST', `/v1/networks/${world.netA.id}/addresses`, {
        body: { address: '10.10.1.1', hostname: 'nochmal.example.test' },
      });
      expect(taken.status, taken.text).toBe(409);
      expect(['gateway_protected', 'duplicate', 'address_in_use']).toContain(taken.code);

      for (const body of [
        { address: '10.10.1.60', status: 'gateway' },
        { address: '10.10.1.60', gatewayRole: 'primary' },
      ]) {
        const res = await api(subject, 'POST', `/v1/networks/${world.netA.id}/addresses`, { body });
        expect(res.status, res.text).toBe(400);
        expect(res.code).toBe('validation_failed');
      }
      const normal = (await addressRow(world.addressA.id))!;
      const promote = await api(subject, 'PATCH', `/v1/addresses/${normal.id}`, {
        body: { version: normal.version, status: 'gateway' },
      });
      expect(promote.status).toBe(400);
      const bulkPromote = await api(subject, 'POST', '/v1/addresses/bulk', {
        body: { action: 'update', ids: [normal.id], patch: { status: 'gateway' } },
      });
      expect(bulkPromote.status).toBe(400);
    }
  });

  it('API: „nächste freie IP“ liefert nie ein Gateway', async () => {
    const { op } = world.subjects;
    const preview = await api(op, 'GET', `/v1/networks/${world.netA.id}/addresses/next-free`, {
      query: { count: 5 },
    });
    expect(preview.status).toBe(200);
    expect(preview.text).not.toMatch(/"10\.10\.1\.[12]"/);
    const allocated = await api(op, 'POST', `/v1/networks/${world.netA.id}/addresses/allocate`, {
      body: { count: 3 },
    });
    expect(allocated.status, allocated.text).toBe(200);
    const addresses = (allocated.json as { items: { address: string }[] }).items.map(
      (item) => item.address,
    );
    expect(addresses).not.toContain('10.10.1.1');
    expect(addresses).not.toContain('10.10.1.2');
  });

  it('API: Gateway-Adresse einem Kunden zuweisen oder entziehen ⇒ 409', async () => {
    for (const subject of writers()) {
      const assign = await api(
        subject,
        'PUT',
        `/v1/addresses/${world.gatewayShared.addressId}/assignment`,
        { body: { customerId: world.customerA.id } },
      );
      expect(assign.status, `${subject.label}: ${assign.text}`).toBe(409);
      expect(assign.code).toBe('gateway_protected');
      const release = await api(
        subject,
        'DELETE',
        `/v1/addresses/${world.gatewayShared.addressId}/assignment`,
        { body: {} },
      );
      expect(release.status, `${subject.label}: ${release.text}`).toBe(409);
      expect(release.code).toBe('gateway_protected');
    }
  });

  it('Server Actions der Adresspflege (Betreiber und Portal): gateway_protected', async () => {
    for (const [actions, subjects] of [
      [staffActions, writers()],
      [portalActions, [world.subjects.aAdmin, world.subjects.aUser]],
    ] as const) {
      for (const name of [
        'updateAddressAction',
        'releaseAddressAction',
        'bulkAddressAction',
        'createAddressAction',
      ]) {
        expect(wrapperMeta(actions[name]), name).not.toBeNull();
      }
      for (const subject of subjects) {
        const row = (await addressRow(world.gatewayA.addressId))!;
        expect(
          actionCode(
            await action(subject, actions.updateAddressAction!, {
              id: row.id,
              version: row.version,
              description: 'per Action',
            }),
          ),
          subject.label,
        ).toBe('gateway_protected');
        expect(
          actionCode(
            await action(subject, actions.releaseAddressAction!, {
              id: row.id,
              version: row.version,
            }),
          ),
        ).toBe('gateway_protected');
        expect(
          actionCode(
            await action(subject, actions.bulkAddressAction!, {
              action: 'release',
              ids: [row.id],
            }),
          ),
        ).toBe('gateway_protected');
        expect(
          actionCode(
            await action(subject, actions.bulkAddressAction!, {
              action: 'update',
              ids: [row.id],
              patch: { description: 'bulk per Action' },
            }),
          ),
        ).toBe('gateway_protected');
        const created = await action(subject, actions.createAddressAction!, {
          networkId: world.netA.id,
          address: '10.10.1.1',
        });
        expect(['gateway_protected', 'duplicate', 'address_in_use']).toContain(actionCode(created));
      }
    }
  });
});

describe('CSV-Import', () => {
  it('Adressimport: Gateway-Zeilen sind Fehlerzeilen, die Übernahme ändert sie nicht', async () => {
    for (const subject of [...writers(), world.subjects.aAdmin]) {
      const upload = await api(subject, 'POST', '/v1/import/addresses', {
        form: csvForm(
          [
            'address;status;hostname;description',
            // vorhandenes Gateway überschreiben
            '10.10.1.1;assigned;uebernommen.example.test;per Import',
            '10.10.1.2;reserved;;per Import',
            // neue Adresse als Gateway anlegen
            '10.10.1.70;gateway;neues-gw.example.test;per Import',
          ].join('\n'),
          { updateExisting: 'true', networkId: String(world.netA.id) },
        ),
      });
      expect(upload.status, `${subject.label}: ${upload.text}`).toBe(201);
      const job = upload.json as {
        id: number;
        stats: { ok: number; errors: number; conflicts: number };
        report: { code: string | null; result: string }[];
      };
      expect(job.stats.ok, JSON.stringify(job.report)).toBe(0);
      expect(job.report.map((row) => row.code)).toEqual([
        'gateway_protected',
        'gateway_protected',
        'gateway_protected',
      ]);
      const commit = await api(subject, 'POST', `/v1/import/${job.id}/commit`, {
        body: { skipInvalid: true },
      });
      expect(commit.status, commit.text).toBeLessThan(500);
      expect(await snapshotGateways()).toBe(before);
      expect(
        await getDb().select().from(ipAddresses).where(eq(ipAddresses.addressText, '10.10.1.70')),
      ).toEqual([]);
    }
  });

  it('Prefix-Import (darf Gateways setzen): nur Superadmin und Netzadmin', async () => {
    const csv = 'cidr;name;gateways\n10.99.0.0/24;Import-Netz;10.99.0.1\n';
    for (const subject of [
      world.subjects.op,
      world.subjects.ro,
      world.subjects.aAdmin,
      world.subjects.aUser,
    ]) {
      const res = await api(subject, 'POST', '/v1/import/prefixes', { form: csvForm(csv) });
      expect(res.status, `${subject.label}: ${res.text}`).toBe(403);
    }
    expect(await snapshotGateways()).toBe(before);
  });
});

describe('„Netz bearbeiten“ – der einzige Weg', () => {
  const newGateway = { address: '10.10.1.254', role: 'secondary', isDefaultRoute: false };

  it('Operator, Leser und Kunden: 403 – per API und per Server Action', async () => {
    const input = await currentInput(world.netA.id, 'Gateway ergänzen (Ticket 4711)');
    const changed = {
      ...input,
      settings: { ...input.settings, gateways: [...input.settings.gateways, newGateway] },
    };
    for (const subject of [
      world.subjects.op,
      world.subjects.opSiteB,
      world.subjects.ro,
      world.subjects.aAdmin,
      world.subjects.aUser,
      world.subjects.aRead,
    ]) {
      const res = await api(subject, 'PUT', `/v1/networks/${world.netA.id}/settings`, {
        body: changed,
      });
      expect(res.status, `${subject.label}: ${res.text}`).toBe(403);
      const viaAction = await action(subject, editActions.editNetworkAction!, {
        id: world.netA.id,
        ...changed,
      });
      expect(actionCode(viaAction), subject.label).toBe('forbidden');
    }
    expect(await snapshotGateways()).toBe(before);
  });

  it('Netzadmin eines anderen Standorts: kein Zugriff auf dieses Netz', async () => {
    const input = await currentInput(world.netA.id, 'Gateway ergänzen (Ticket 4711)');
    const res = await api(naSiteB, 'PUT', `/v1/networks/${world.netA.id}/settings`, {
      body: {
        ...input,
        settings: { ...input.settings, gateways: [...input.settings.gateways, newGateway] },
      },
    });
    expect([403, 404], res.text).toContain(res.status);
    expect(await snapshotGateways()).toBe(before);
  });

  it('ohne Begründung: 400; mit alter Anmeldung: reauth_required; per API-Token: abgelehnt', async () => {
    const { na, sa } = world.subjects;
    const withoutReason = await currentInput(world.netA.id, undefined);
    const noReason = await api(na, 'PUT', `/v1/networks/${world.netA.id}/settings`, {
      body: {
        ...withoutReason,
        settings: {
          ...withoutReason.settings,
          gateways: [...withoutReason.settings.gateways, newGateway],
        },
      },
    });
    expect(noReason.status, noReason.text).toBe(400);
    for (const reason of ['', '   ', 'x']) {
      const res = await api(na, 'PUT', `/v1/networks/${world.netA.id}/settings`, {
        body: { ...withoutReason, reason },
      });
      expect(res.status, `Begründung ${JSON.stringify(reason)}: ${res.text}`).toBe(400);
    }

    const input = await currentInput(world.netA.id, 'Gateway ergänzen (Ticket 4711)');
    const changed = {
      ...input,
      settings: { ...input.settings, gateways: [...input.settings.gateways, newGateway] },
    };
    await ageReauth(na, 16);
    const stale = await api(na, 'PUT', `/v1/networks/${world.netA.id}/settings`, { body: changed });
    expect(stale.code, stale.text).toBe('reauth_required');
    expect([401, 403]).toContain(stale.status);
    const staleAction = await action(na, editActions.editNetworkAction!, {
      id: world.netA.id,
      ...changed,
    });
    expect(actionCode(staleAction)).toBe('reauth_required');
    expect(await snapshotGateways()).toBe(before);

    // API-Token eines Superadmins: Tokens können sich nicht erneut ausweisen.
    const account = (await import('@/app/(account)/account/security/actions')) as Record<
      string,
      AnyAction
    >;
    const created = await action(sa, account.createApiTokenAction!, {
      name: 'Gateway-Versuch',
      scopes: [],
      readOnly: false,
      expiresInDays: 1,
    });
    expect(created.ok, JSON.stringify(created)).toBe(true);
    const token = (created as { ok: true; data: { token: string } }).data.token;
    const viaToken = await api(
      withBearer(sa, token),
      'PUT',
      `/v1/networks/${world.netA.id}/settings`,
      { body: changed },
    );
    expect(viaToken.status, viaToken.text).toBeGreaterThanOrEqual(400);
    expect(viaToken.status).toBeLessThan(500);
    expect(await snapshotGateways()).toBe(before);
  });

  it('ohne Gateway-Änderung genügt die bestehende Anmeldung; Gateways bleiben unberührt', async () => {
    const { na } = world.subjects;
    await ageReauth(na, 60);
    const input = await currentInput(world.netA.id, 'Beschreibung präzisiert');
    const res = await api(na, 'PUT', `/v1/networks/${world.netA.id}/settings`, {
      body: { ...input, description: 'Server von Alpha (Rack 12)' },
    });
    expect(res.status, res.text).toBe(200);
    expect((await prefixRow(world.netA.id))!.description).toBe('Server von Alpha (Rack 12)');
    expect(await snapshotGateways()).toBe(before);
  });

  it('Kontrolle: Netzadmin mit Begründung und frischer Anmeldung ändert die Gateways', async () => {
    const { na } = world.subjects;
    await refreshReauth(na);
    const input = await currentInput(world.netA.id, 'Zweites Gateway für Wartung (Ticket 4711)');
    const res = await api(na, 'PUT', `/v1/networks/${world.netA.id}/settings`, {
      body: {
        ...input,
        settings: { ...input.settings, gateways: [...input.settings.gateways, newGateway] },
      },
    });
    expect(res.status, res.text).toBe(200);
    const row = (
      await getDb().select().from(ipAddresses).where(eq(ipAddresses.addressText, '10.10.1.254'))
    )[0];
    expect(row?.status).toBe('gateway');
    expect(await snapshotGateways()).not.toBe(before);

    // Die Begründung steht im Audit-Eintrag desselben Vorgangs.
    const entries = await getDb().select().from(auditLog).orderBy(auditLog.id);
    const edit = entries.findLast((entry) => entry.entityId === world.netA.id);
    expect(JSON.stringify(edit)).toContain('Zweites Gateway für Wartung (Ticket 4711)');
    expect(edit?.actorUserId).toBe(na.userId);

    // Und auch das neue Gateway ist sofort über die Adresspflege gesperrt.
    const patch = await api(world.subjects.sa, 'PATCH', `/v1/addresses/${row!.id}`, {
      body: { version: row!.version, hostname: 'x.example.test' },
    });
    expect(patch.code).toBe('gateway_protected');
  });
});

describe('Datenbank (vierte Ebene): Trigger ohne Kontext „Netz bearbeiten“', () => {
  const expectRejected = async (statement: ReturnType<typeof sql>) => {
    await expect(getDb().execute(statement)).rejects.toThrow();
  };

  it('UPDATE, DELETE und INSERT von Gateway-Zeilen schlagen fehl', async () => {
    const snapshot = await snapshotGateways();
    const id = world.gatewayB.addressId;
    await expectRejected(sql`UPDATE ip_addresses SET hostname = 'x' WHERE id = ${id}`);
    await expectRejected(sql`UPDATE ip_addresses SET status = 'assigned' WHERE id = ${id}`);
    await expectRejected(sql`DELETE FROM ip_addresses WHERE id = ${id}`);
    await expectRejected(
      sql`UPDATE ip_addresses SET status = 'gateway' WHERE id = ${world.addressB.id}`,
    );
    await expectRejected(sql`
      INSERT INTO ip_addresses (family, address, address_text, prefix_id, status)
      SELECT family, UNHEX('0000000000000000000000000A4202C8'), '10.66.2.200', prefix_id, 'gateway'
      FROM ip_addresses WHERE id = ${world.addressB.id}
    `);
    expect(await snapshotGateways()).toBe(snapshot);
  });
});
