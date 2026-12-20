/**
 * AP-08 – Rechte-Matrix (A §2.2) über den Matrix-Testgenerator aus AP-02: je Zelle ein Test.
 * Zeile 6 `network.edit`, 7 `network.gateways`, 8 `network.read`; dazu Zeile 5 für das Anlegen.
 *
 * Kernaussage: Gateways ändern ausschließlich Superadmin und Netzadmin – über
 * `createNetwork`/`editNetwork`. Operator und Kunden erhalten 403.
 */
import { beforeAll, expect } from 'vitest';
import type { NetworkStaffDto } from '@/server/contracts/networks';
import { networkService } from '@/server/services/network';
import { type TenantFixture, createTenantFixture, staffActor } from '@tests/factories';
import { MATRIX_ROLES, describeMatrix, expectCell } from '@tests/matrix';
import { gatewayRowsOf, prefixByCidr, prefixById } from '../prefix/support/helpers';
import { REASON, editFrom, gw, networkInput, settings } from './support';

let f: TenantFixture;
const root = staffActor('superadmin');
const fixture = () => ({ customerId: f.customerA.id });
const current = () => networkService.get(root, f.netA.id) as Promise<NetworkStaffDto>;

beforeAll(async () => {
  f = await createTenantFixture();
});

describeMatrix(
  'network.read',
  async (actor, allowed) => {
    const dto = await expectCell(() => networkService.get(actor, f.netA.id), allowed);
    expect(dto?.gateways.map((g) => g.address)).toEqual(['10.1.1.1']);
  },
  { fixture },
);

describeMatrix(
  'network.edit',
  async (actor, allowed, { role }) => {
    const before = await current();
    const description = `bearbeitet von ${role}`;
    await expectCell(
      () => networkService.previewEdit(actor, f.netA.id, editFrom(before, { description })),
      allowed,
    );
    await expectCell(
      () => networkService.editNetwork(actor, f.netA.id, editFrom(before, { description })),
      allowed,
    );
    expect((await prefixById(f.netA.id)).description === description).toBe(allowed);
  },
  { fixture },
);

describeMatrix(
  'network.gateways',
  async (actor, allowed, { role }) => {
    const before = await current();
    const rows = await gatewayRowsOf(f.netA.id);
    const extra = gw(`10.1.1.${210 + MATRIX_ROLES.indexOf(role)}`, { role: 'secondary' });
    const input = editFrom(before, {
      settings: { gateways: [...editFrom(before).settings.gateways, extra] },
    });
    await expectCell(() => networkService.previewEdit(actor, f.netA.id, input), allowed);
    await expectCell(() => networkService.editNetwork(actor, f.netA.id, input), allowed);
    expect((await gatewayRowsOf(f.netA.id)).length - rows.length).toBe(allowed ? 1 : 0);
  },
  { fixture, title: 'editNetwork ändert die Gateway-Liste' },
);

describeMatrix(
  'network.gateways',
  async (actor, allowed, { role }) => {
    const third = 120 + MATRIX_ROLES.indexOf(role);
    const cidr = `10.1.${third}.0/24`;
    await expectCell(
      () =>
        networkService.createNetwork(
          actor,
          networkInput(cidr, {
            reason: REASON,
            settings: settings({ gateways: [gw(`10.1.${third}.1`)] }),
          }),
        ),
      allowed,
    );
    expect((await prefixByCidr(cidr)) !== null).toBe(allowed);
  },
  { fixture, title: 'createNetwork mit Gateways' },
);

describeMatrix(
  'prefix.write',
  async (actor, allowed, { role }) => {
    const cidr = `10.1.${130 + MATRIX_ROLES.indexOf(role)}.0/24`;
    await expectCell(() => networkService.createNetwork(actor, networkInput(cidr)), allowed);
    expect((await prefixByCidr(cidr)) !== null).toBe(allowed);
  },
  { fixture, title: 'createNetwork ohne Gateways' },
);
