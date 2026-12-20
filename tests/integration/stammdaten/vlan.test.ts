/** AP-04 – `vlanService`: Soft-Delete, Abhängigkeiten, Matrix (Zeile 3), Standort-Scope. */
import { beforeAll, describe, expect, it } from 'vitest';
import { vlanService } from '@/server/services/vlan';
import { siteService } from '@/server/services/site';
import { ConflictError, ForbiddenError, NotFoundError } from '@/server/errors';
import { getDb } from '@/server/db/client';
import { networkSettings } from '@/server/db/schema';
import { eq } from 'drizzle-orm';
import {
  type TenantFixture,
  createNetwork,
  createSite,
  createTenantFixture,
  createVlan,
  customerActor,
  staffActor,
} from '@tests/factories';
import { expectMatrix, lastAudit } from './helpers';

let f: TenantFixture;
const sa = staffActor('superadmin');

beforeAll(async () => {
  f = await createTenantFixture();
});

describe('vlanService', () => {
  it('legt VLANs an (VID je Standort eindeutig) und schreibt Audit', async () => {
    const vlan = await vlanService.create(sa, { siteId: f.siteB.id, vid: 20, name: 'Server' });
    expect(vlan).toMatchObject({
      vid: 20,
      name: 'Server',
      site: { code: 'BER1' },
      networkCount: 0,
    });
    expect(await lastAudit('vlan', vlan.id, 'vlan.create')).toMatchObject({ siteId: f.siteB.id });
    await expect(
      vlanService.create(sa, { siteId: f.siteB.id, vid: 20, name: 'Doppelt' }),
    ).rejects.toMatchObject({
      code: 'duplicate',
      details: { field: 'vid' },
    });
    // gleiche VID an einem anderen Standort ist erlaubt
    await expect(
      vlanService.create(sa, { siteId: f.siteA.id, vid: 20, name: 'FRA' }),
    ).resolves.toBeDefined();
  });

  it('Standort kommt aus dem Client: unbekannter oder gelöschter Standort ⇒ 404', async () => {
    await expect(
      vlanService.create(sa, { siteId: 999_999, vid: 5, name: 'x' }),
    ).rejects.toBeInstanceOf(NotFoundError);
    const site = await createSite({ deletedAt: new Date() });
    await expect(
      vlanService.create(sa, { siteId: site.id, vid: 5, name: 'x' }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('Update: Diff im Audit, Standort bleibt unveränderlich', async () => {
    const vlan = await vlanService.create(sa, { siteId: f.siteB.id, vid: 30, name: 'Alt' });
    const updated = await vlanService.update(sa, vlan.id, { name: 'Neu', description: 'Test' });
    expect(updated).toMatchObject({ name: 'Neu', description: 'Test', site: { id: f.siteB.id } });
    expect((await lastAudit('vlan', vlan.id, 'vlan.update'))?.diff).toEqual({
      name: ['Alt', 'Neu'],
      description: [null, 'Test'],
    });
  });

  it('list/listForSite/get zählen Netze und filtern nach Standort', async () => {
    const page = await vlanService.list(sa, { siteId: f.siteA.id, limit: 50 });
    const used = page.items.find((v) => v.id === f.vlanA.id);
    expect(used?.networkCount).toBe(1);
    expect((await vlanService.listForSite(sa, f.siteA.id)).map((v) => v.id)).toContain(f.vlanA.id);
    await expect(vlanService.listForSite(sa, 999_999)).rejects.toBeInstanceOf(NotFoundError);
    expect((await vlanService.get(sa, f.vlanA.id)).networkCount).toBe(1);
  });

  it('Keyset-Paginierung über Standortcode und VID', async () => {
    const site = await createSite({ code: 'ZZ9' });
    for (const vid of [11, 12, 13]) await createVlan(site.id, { vid, name: `V${vid}` });
    const first = await vlanService.list(sa, { siteId: site.id, limit: 2 });
    expect(first.items.map((v) => v.vid)).toEqual([11, 12]);
    const second = await vlanService.list(sa, {
      siteId: site.id,
      limit: 2,
      cursor: first.nextCursor!,
    });
    expect(second.items.map((v) => v.vid)).toEqual([13]);
    expect(second.nextCursor).toBeNull();
  });

  it('Löschen abgelehnt, solange ein Netz das VLAN verwendet; sonst Soft-Delete und Wiederherstellen', async () => {
    await expect(vlanService.remove(sa, f.vlanA.id)).rejects.toMatchObject({
      code: 'conflict',
      details: { blockedBy: { networks: 1 } },
    });

    const vlan = await vlanService.create(sa, { siteId: f.siteB.id, vid: 40, name: 'Temp' });
    await vlanService.remove(sa, vlan.id);
    await expect(vlanService.get(sa, vlan.id).then((v) => v.deletedAt)).resolves.toBeTruthy();
    expect(
      (await vlanService.list(sa, { siteId: f.siteB.id, limit: 500 })).items.map((v) => v.id),
    ).not.toContain(vlan.id);
    // VID wieder vergebbar, Wiederherstellen dann Konflikt
    const again = await vlanService.create(sa, { siteId: f.siteB.id, vid: 40, name: 'Neu' });
    await expect(vlanService.restore(sa, vlan.id)).rejects.toMatchObject({ code: 'duplicate' });
    await vlanService.remove(sa, again.id);
    expect((await vlanService.restore(sa, vlan.id)).deletedAt).toBeNull();
    expect(await lastAudit('vlan', vlan.id, 'vlan.restore')).toBeDefined();
  });

  it('Wiederherstellen scheitert bei gelöschtem Standort', async () => {
    const site = await createSite();
    const vlan = await vlanService.create(sa, { siteId: site.id, vid: 7, name: 'x' });
    await vlanService.remove(sa, vlan.id);
    await siteService.remove(sa, site.id);
    await expect(vlanService.restore(sa, vlan.id)).rejects.toBeInstanceOf(ConflictError);
  });

  it('Netzbezug verhindert das Löschen, bis das VLAN frei ist', async () => {
    const vlan = await createVlan(f.siteB.id, { vid: 90, name: 'ref' });
    const net = await createNetwork('10.2.9.0/24', { siteId: f.siteB.id, vlanId: vlan.id });
    await expect(vlanService.remove(sa, vlan.id)).rejects.toBeInstanceOf(ConflictError);
    await getDb()
      .update(networkSettings)
      .set({ vlanId: null })
      .where(eq(networkSettings.prefixId, net.id));
    await expect(vlanService.remove(sa, vlan.id)).resolves.toBeUndefined();
  });
});

describe('vlanService – Rechte (Matrix Zeilen 1 und 3)', () => {
  it('Zeile 3 – schreiben: Superadmin und Netzadmin', async () => {
    let vid = 200;
    const { results, expected } = await expectMatrix('vlan.write', f.customerA.id, (actor) =>
      vlanService.create(actor, { siteId: f.siteA.id, vid: vid++, name: 'm' }),
    );
    expect(results).toEqual(expected);
    expect(results).toMatchObject({
      superadmin: 'allowed',
      netadmin: 'allowed',
      operator: 'forbidden',
      readonly: 'forbidden',
      customer_admin: 'forbidden',
      customer_user: 'forbidden',
    });
  });

  it('Zeile 1 – lesen: Betreiber ja, Kunden 403', async () => {
    const { results, expected } = await expectMatrix('site.read', f.customerA.id, (actor) =>
      vlanService.get(actor, f.vlanA.id),
    );
    expect(results).toEqual(expected);
  });

  it('Netzadmin mit Standort-Scope pflegt VLANs des eigenen Standorts, nicht fremder', async () => {
    const na = staffActor('netadmin', { siteId: f.siteA.id });
    const own = await vlanService.create(na, { siteId: f.siteA.id, vid: 300, name: 'own' });
    await expect(vlanService.update(na, own.id, { name: 'own2' })).resolves.toMatchObject({
      name: 'own2',
    });
    await expect(vlanService.remove(na, own.id)).resolves.toBeUndefined();

    // fremder Standort: nicht sichtbar ⇒ 404
    await expect(
      vlanService.create(na, { siteId: f.siteB.id, vid: 301, name: 'x' }),
    ).rejects.toBeInstanceOf(NotFoundError);
    const foreign = await createVlan(f.siteB.id, { vid: 302 });
    await expect(vlanService.update(na, foreign.id, { name: 'x' })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(vlanService.get(na, foreign.id)).rejects.toBeInstanceOf(NotFoundError);
    expect(
      (await vlanService.list(na, { limit: 500 })).items.every((v) => v.site.id === f.siteA.id),
    ).toBe(true);
  });

  it('Operator mit Standort-Scope darf VLANs lesen, aber nicht schreiben', async () => {
    const op = staffActor('operator', { siteId: f.siteA.id });
    await expect(vlanService.get(op, f.vlanA.id)).resolves.toBeDefined();
    await expect(
      vlanService.create(op, { siteId: f.siteA.id, vid: 400, name: 'x' }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('Kundenakteure ⇒ 403', async () => {
    const ka = customerActor('customer_user', f.customerA.id);
    await expect(vlanService.list(ka, { limit: 10 })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(vlanService.listForSite(ka, f.siteA.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(vlanService.update(ka, f.vlanA.id, { name: 'x' })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(vlanService.remove(ka, f.vlanA.id)).rejects.toBeInstanceOf(ForbiddenError);
  });
});
