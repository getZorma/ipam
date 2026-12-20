/**
 * AP-07 – Rechte-Matrix (A §2.2) über den Matrix-Testgenerator aus AP-02: je Zelle ein Test.
 * Zeile 4 `prefix.read`, 5 `prefix.write`, 14 `prefix.next_free`, 15 `prefix.allocate`.
 *
 * Alle Objekte sind auch für die Kundenrollen sichtbar (Kunde A zugewiesen) – „nicht erlaubt“
 * heißt hier deshalb immer 403, nie 404.
 */
import { beforeAll, expect } from 'vitest';
import { prefixService } from '@/server/services/prefix';
import {
  type TenantFixture,
  createContainer,
  createTenantFixture,
  staffActor,
} from '@tests/factories';
import { MATRIX_ROLES, describeMatrix, expectCell } from '@tests/matrix';
import { networkInput } from '../network/support';
import { prefixByCidr, prefixById } from './support/helpers';

let f: TenantFixture;
let own: Awaited<ReturnType<typeof createContainer>>;
let serial = 0;
const root = staffActor('superadmin');
const fixture = () => ({ customerId: f.customerA.id });

beforeAll(async () => {
  f = await createTenantFixture();
  own = await createContainer('11.0.0.0/16', { customerId: f.customerA.id });
});

/** Frischer Container unterhalb des Kundencontainers – für alle Rollen sichtbar. */
async function freshChild() {
  serial += 1;
  return createContainer(`11.0.${serial}.0/24`, {
    parentId: own.id,
    customerId: null,
    effectiveCustomerId: f.customerA.id,
  });
}

describeMatrix(
  'prefix.read',
  async (actor, allowed) => {
    await expectCell(() => prefixService.list(actor, { limit: 10 }), allowed);
    await expectCell(() => prefixService.get(actor, own.id), allowed);
    await expectCell(() => prefixService.children(actor, own.id), allowed);
    await expectCell(() => prefixService.children(actor, null), allowed);
    await expectCell(() => prefixService.ancestors(actor, f.netA.id), allowed);
    await expectCell(() => prefixService.usage(actor, f.netA.id), allowed);
  },
  { fixture },
);

describeMatrix(
  'prefix.write',
  async (actor, allowed, { role }) => {
    const cidr = `12.${MATRIX_ROLES.indexOf(role)}.0.0/16`;
    await expectCell(
      () => prefixService.createContainer(actor, { cidr, status: 'active' }),
      allowed,
    );
    expect((await prefixByCidr(cidr)) !== null).toBe(allowed);
  },
  { fixture, title: 'createContainer' },
);

describeMatrix(
  'prefix.write',
  async (actor, allowed) => {
    const target = await freshChild();
    await expectCell(
      () => prefixService.updateContainer(actor, target.id, { version: 1, name: 'geändert' }),
      allowed,
    );
    expect((await prefixById(target.id)).name).toBe(allowed ? 'geändert' : null);
  },
  { fixture, title: 'updateContainer' },
);

describeMatrix(
  'prefix.write',
  async (actor, allowed) => {
    const target = await freshChild();
    await expectCell(
      () => prefixService.split(actor, target.id, { prefixLen: 25, dryRun: true, version: 1 }),
      allowed,
    );
    await expectCell(
      () => prefixService.split(actor, target.id, { prefixLen: 25, dryRun: false, version: 1 }),
      allowed,
    );
    expect(await prefixService.children(root, target.id)).toHaveLength(allowed ? 2 : 0);
  },
  { fixture, title: 'split' },
);

describeMatrix(
  'prefix.write',
  async (actor, allowed) => {
    const target = await freshChild();
    await expectCell(() => prefixService.remove(actor, target.id, { version: 1 }), allowed);
    expect((await prefixById(target.id)).deletedAt !== null).toBe(allowed);

    // Wiederherstellen: der gelöschte Prefix bleibt für den Kunden „sein“ Objekt ⇒ 403, nicht 404.
    if (!allowed) await prefixService.remove(root, target.id, { version: 1 });
    await expectCell(() => prefixService.restore(actor, target.id), allowed);
    expect((await prefixById(target.id)).deletedAt === null).toBe(allowed);
    await expectCell(() => prefixService.listTrash(actor, { limit: 10 }), allowed);
  },
  { fixture, title: 'remove, restore, listTrash' },
);

describeMatrix(
  'prefix.next_free',
  async (actor, allowed) => {
    await expectCell(() => prefixService.freeBlocks(actor, own.id), allowed);
    await expectCell(
      () =>
        prefixService.nextFree(actor, own.id, { prefixLen: 24, count: 2, strategy: 'first_fit' }),
      allowed,
    );
  },
  { fixture },
);

describeMatrix(
  'prefix.allocate',
  async (actor, allowed) => {
    const pool = await freshChild();
    const { cidr: _cidr, ...network } = networkInput('0.0.0.0/0');
    const result = await expectCell(
      () =>
        prefixService.allocate(actor, pool.id, { prefixLen: 26, strategy: 'first_fit', network }),
      allowed,
    );
    expect(result?.prefix.parentId).toBe(allowed ? pool.id : undefined);
    expect(await prefixService.children(root, pool.id)).toHaveLength(allowed ? 1 : 0);
  },
  { fixture },
);
