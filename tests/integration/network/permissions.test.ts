/**
 * AP-08 – Rechte je Rolle (Matrix A §2.2, Zeilen 6, 7, 8), Kundensicht, Standort-Scope,
 * API-Token und Mandantentrennung. Operator und Kunden können weder Netze anlegen noch
 * bearbeiten – Gateways ändert ausschließlich createNetwork/editNetwork (SA/NA).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { type Permission, matrixRow } from '@/server/authz/permissions';
import type { Actor } from '@/server/authz/types';
import type { Role } from '@/server/contracts/enums';
import {
  type NetworkStaffDto,
  networkCustomerDtoSchema,
  networkStaffDtoSchema,
} from '@/server/contracts/networks';
import { networkService } from '@/server/services/network';
import {
  MATRIX_ROLES,
  type TenantFixture,
  actorsForMatrix,
  asApiToken,
  createDhcpRange,
  createTenantFixture,
  customerActor,
  staffActor,
} from '@tests/factories';
import { expectCell } from '@tests/matrix';
import { expectCode, gatewayRowsOf, prefixByCidr, prefixById } from '../prefix/support/helpers';
import { REASON, editFrom, gw, networkInput, settings } from './support';

let f: TenantFixture;
let actors: Record<Role, Actor>;
const root = staffActor('superadmin');

beforeAll(async () => {
  f = await createTenantFixture();
  actors = actorsForMatrix({ customerId: f.customerA.id });
  await createDhcpRange(f.netA.id, '10.1.1.100', '10.1.1.150');
  await createDhcpRange(f.netShared.id, '10.1.3.100', '10.1.3.150');
});

const allowed = (permission: Permission, role: Role) =>
  matrixRow(permission).cells[role] !== 'deny';

/** Erwartung der Matrixzelle über die gemeinsame Hilfe aus AP-02 (erlaubt ⇒ gelingt, sonst 403). */
async function expectByMatrix(permission: Permission, role: Role, run: () => Promise<unknown>) {
  await expectCell(run, allowed(permission, role));
}

const current = () => networkService.get(root, f.netA.id) as Promise<NetworkStaffDto>;

describe.each(MATRIX_ROLES)('Matrix – Rolle %s', (role) => {
  it('Zeile 8 · network.read: Netzeinstellungen und Gateways ansehen', async () => {
    const actor = actors[role];
    expect(allowed('network.read', role)).toBe(true);
    const dto = await networkService.get(actor, f.netA.id);
    expect(dto.gateways.map((g) => g.address)).toEqual(['10.1.1.1']);
    expect(dto.vlan).toMatchObject({ vid: 101 });

    if (actor.type === 'staff') {
      const parsed = networkStaffDtoSchema.strict().parse(dto);
      expect(parsed.gateways[0]).toHaveProperty('device');
      expect(parsed).toHaveProperty('dhcpNote');
      expect(parsed.prefix.internalNote).toBe('intern: Vertrag 4711');
      expect(parsed.capabilities.canSeeStaffFields).toBe(true);
    } else {
      // Kunden-DTO: keine Geräte, Notizen, DHCP-Notiz, Versionen oder internen Prefix-Felder.
      const parsed = networkCustomerDtoSchema.strict().parse(dto);
      expect(parsed.shared).toBe(false);
      expect(parsed.gateways[0]).not.toHaveProperty('device');
      expect(parsed.gateways[0]).not.toHaveProperty('note');
      expect(parsed).not.toHaveProperty('dhcpNote');
      expect(parsed).not.toHaveProperty('settingsVersion');
      expect(parsed.prefix).not.toHaveProperty('internalNote');
      expect(parsed.capabilities).toMatchObject({
        canEditNetwork: false,
        canEditGateways: false,
        canSeeStaffFields: false,
        canAssignCustomer: false,
        canWriteAddresses: true,
        editableAddressFields: ['hostname', 'description', 'mac', 'status'],
      });
    }
    expect(dto.capabilities.canEditNetwork).toBe(allowed('network.edit', role));
    expect(dto.capabilities.canEditGateways).toBe(allowed('network.gateways', role));
  });

  it('Zeile 6 · network.edit: Netz bearbeiten und Vorschau', async () => {
    const actor = actors[role];
    const before = await current();
    const name = `geändert von ${role}`;
    await expectByMatrix('network.edit', role, () =>
      networkService.previewEdit(actor, f.netA.id, editFrom(before, { name })),
    );
    await expectByMatrix('network.edit', role, () =>
      networkService.editNetwork(actor, f.netA.id, editFrom(before, { name })),
    );
    const after = await prefixById(f.netA.id);
    expect(after.name === name).toBe(allowed('network.edit', role));
  });

  it('Zeile 7 · network.gateways: Gateways festlegen, ändern, entfernen', async () => {
    const actor = actors[role];
    const before = await current();
    const rowsBefore = await gatewayRowsOf(f.netA.id);
    const withSecond = editFrom(before, {
      settings: {
        gateways: [
          ...editFrom(before).settings.gateways,
          gw(`10.1.1.${200 + MATRIX_ROLES.indexOf(role)}`, { role: 'secondary' }),
        ],
      },
    });
    await expectByMatrix('network.gateways', role, () =>
      networkService.editNetwork(actor, f.netA.id, withSecond),
    );
    const rowsAfter = await gatewayRowsOf(f.netA.id);
    expect(rowsAfter.length - rowsBefore.length).toBe(allowed('network.gateways', role) ? 1 : 0);

    // Entfernen aller Gateways – ebenfalls nur mit dem Recht.
    const now = await current();
    await expectByMatrix('network.gateways', role, () =>
      networkService.editNetwork(
        actor,
        f.netA.id,
        editFrom(now, { settings: { gateways: [gw('10.1.1.1', { isDefaultRoute: true })] } }),
      ),
    );
    expect((await gatewayRowsOf(f.netA.id)).map((r) => r.id)).toEqual(rowsBefore.map((r) => r.id));
  });

  it('Zeile 5 · Netz anlegen (mit und ohne Gateways)', async () => {
    const actor = actors[role];
    const index = MATRIX_ROLES.indexOf(role);
    const plain = `10.1.${100 + index}.0/24`;
    const withGateway = `10.1.${110 + index}.0/24`;
    await expectByMatrix('prefix.write', role, () =>
      networkService.createNetwork(actor, networkInput(plain)),
    );
    await expectByMatrix('network.gateways', role, () =>
      networkService.createNetwork(
        actor,
        networkInput(withGateway, {
          reason: REASON,
          settings: settings({ gateways: [gw(`10.1.${110 + index}.1`)] }),
        }),
      ),
    );
    expect((await prefixByCidr(plain)) !== null).toBe(allowed('prefix.write', role));
    expect((await prefixByCidr(withGateway)) !== null).toBe(allowed('network.gateways', role));
  });
});

describe('Kundensicht', () => {
  it('geteiltes Netz: shared = true, Gateways und DNS sichtbar, keine Betreiber-Vermerke', async () => {
    const kundeA = customerActor('customer_user', f.customerA.id);
    const dto = networkCustomerDtoSchema
      .strict()
      .parse(await networkService.get(kundeA, f.netShared.id));
    expect(dto).toMatchObject({
      shared: true,
      prefix: { cidr: '10.1.3.0/24', parentId: null },
      netmask: '255.255.255.0',
      usableFirst: '10.1.3.1',
      usableLast: '10.1.3.254',
    });
    expect(dto.gateways.map((g) => g.address)).toEqual(['10.1.3.1']);
    expect(dto.dhcpRanges).toEqual([
      expect.objectContaining({ start: '10.1.3.100', end: '10.1.3.150', description: null }),
    ]);
    // Dort darf der Kunde nur Hostname/Beschreibung seiner Einzel-IPs ändern (Zeile 10).
    expect(dto.capabilities).toMatchObject({
      canWriteAddresses: false,
      canAllocateAddress: false,
      canEditNetwork: false,
      editableAddressFields: ['hostname', 'description'],
    });
    // Auslastung: nur die eigene Adresse, nicht die Belegung durch andere.
    expect(dto.prefix.usage).toEqual({ unit: 'count', used: '1', total: null, percent: null });

    const readonly = customerActor('readonly', f.customerA.id);
    const ro = await networkService.get(readonly, f.netA.id);
    expect(networkCustomerDtoSchema.strict().parse(ro).capabilities).toMatchObject({
      canWriteAddresses: false,
      editableAddressFields: [],
    });
  });

  it('Mandantentrennung: Kunde B gegen Netze von Kunde A ⇒ 404', async () => {
    const before = await current();
    for (const role of ['customer_admin', 'customer_user', 'readonly'] as const) {
      const kundeB = customerActor(role, f.customerB.id);
      for (const id of [f.netA.id, f.netA6.id, f.netSiteB.id, f.root4.id]) {
        await expectCode(networkService.get(kundeB, id), 'not_found');
        await expectCode(networkService.previewEdit(kundeB, id, editFrom(before)), 'not_found');
        await expectCode(
          networkService.editNetwork(kundeB, id, editFrom(before, { name: 'gekapert' })),
          'not_found',
        );
      }
      // Das eigene und das geteilte Netz sieht er – ändern darf er auch dort nichts.
      expect((await networkService.get(kundeB, f.netB.id)).prefix.cidr).toBe('10.1.2.0/24');
      const own = (await networkService.get(root, f.netB.id)) as NetworkStaffDto;
      await expectCode(
        networkService.editNetwork(kundeB, f.netB.id, editFrom(own, { name: 'x' })),
        'forbidden',
      );
      await expectCode(
        networkService.editNetwork(
          kundeB,
          f.netB.id,
          editFrom(own, { settings: { gateways: [] } }),
        ),
        'forbidden',
      );
      await expectCode(
        networkService.createNetwork(kundeB, networkInput('10.1.2.0/25')),
        'forbidden',
      );
    }
    expect((await prefixById(f.netA.id)).name).not.toBe('gekapert');
    expect(await gatewayRowsOf(f.netB.id)).toHaveLength(1);
  });
});

describe('Standort-Scope', () => {
  it('Netzadmin Standort A bearbeitet nur Netze seines Standorts', async () => {
    const naA = staffActor('netadmin', { siteId: f.siteA.id });
    const before = await current();
    const edited = await networkService.editNetwork(
      naA,
      f.netA.id,
      editFrom(before, { description: 'vom Standort-Admin' }),
    );
    expect(edited.prefix.description).toBe('vom Standort-Admin');
    await expectCode(networkService.get(naA, f.netSiteB.id), 'not_found');
    const siteB = (await networkService.get(root, f.netSiteB.id)) as NetworkStaffDto;
    await expectCode(
      networkService.editNetwork(naA, f.netSiteB.id, editFrom(siteB, { name: 'x' })),
      'not_found',
    );
    // Anlegen: unter dem eigenen Standort-Container ja, unter dem fremden nein, standortlos nein.
    const created = await networkService.createNetwork(naA, networkInput('10.1.90.0/24'));
    expect(created.prefix.site?.id).toBe(f.siteA.id);
    await expectCode(networkService.createNetwork(naA, networkInput('10.2.90.0/24')), 'forbidden');
    await expectCode(networkService.createNetwork(naA, networkInput('10.4.0.0/24')), 'forbidden');
    // Das Netz an einen fremden Standort zu verlegen, ist ihm nicht möglich: unter einem
    // Container mit Standort widerspricht es der Vererbung, sonst fehlt das Recht am Zielstandort.
    await expectCode(
      networkService.editNetwork(naA, created.prefix.id, editFrom(created, { siteId: f.siteB.id })),
      'prefix_site_mismatch',
    );
    const free = await networkService.createNetwork(
      naA,
      networkInput('10.3.0.0/24', { siteId: f.siteA.id }),
    );
    expect(free.prefix).toMatchObject({ parentId: f.root4.id, site: { id: f.siteA.id } });
    await expectCode(
      networkService.editNetwork(naA, free.prefix.id, editFrom(free, { siteId: f.siteB.id })),
      'forbidden',
    );
    await expectCode(
      networkService.editNetwork(naA, free.prefix.id, editFrom(free, { siteId: null })),
      'forbidden',
    );

    const opA = staffActor('operator', { siteId: f.siteA.id });
    expect((await networkService.get(opA, f.netA.id)).capabilities).toMatchObject({
      canEditNetwork: false,
      canEditGateways: false,
      canWriteAddresses: true,
      canAssignCustomer: true,
    });
    await expectCode(
      networkService.editNetwork(opA, f.netA.id, editFrom(edited, { name: 'x' })),
      'forbidden',
    );
  });
});

describe('API-Tokens', () => {
  it('Token ohne network.gateways ändert keine Gateways; Tokens können nie re-authentifizieren', async () => {
    const before = await current();
    const editOnly = asApiToken(staffActor('netadmin'), {
      scopes: ['network.read', 'network.edit'],
    });
    const renamed = await networkService.editNetwork(
      editOnly,
      f.netA.id,
      editFrom(before, { name: 'per Token' }),
    );
    expect(renamed.prefix.name).toBe('per Token');
    await expectCode(
      networkService.editNetwork(
        editOnly,
        f.netA.id,
        editFrom(renamed, { settings: { gateways: [] } }),
      ),
      'forbidden',
    );
    const full = asApiToken(staffActor('netadmin'));
    await expectCode(
      networkService.editNetwork(
        full,
        f.netA.id,
        editFrom(renamed, { settings: { gateways: [] } }),
      ),
      'reauth_required',
    );
    const preview = await networkService.previewEdit(
      full,
      f.netA.id,
      editFrom(renamed, { settings: { gateways: [] } }),
    );
    expect(preview).toMatchObject({ gatewaysChanged: true, requiresReauth: true });
    const readOnly = asApiToken(staffActor('netadmin'), { readOnly: true });
    await networkService.get(readOnly, f.netA.id);
    await expectCode(
      networkService.editNetwork(readOnly, f.netA.id, editFrom(renamed, { name: 'x' })),
      'forbidden',
    );
    expect(await gatewayRowsOf(f.netA.id)).toHaveLength(1);
  });
});
