/** AP-04 – `siteService`: Soft-Delete, Abhängigkeiten, Matrix (Zeilen 1, 2), Audit. */
import { beforeAll, describe, expect, it } from 'vitest';
import { createSiteInputSchema } from '@/server/contracts';
import { siteService } from '@/server/services/site';
import { vpnTunnels } from '@/server/db/schema';
import { getDb } from '@/server/db/client';
import { ConflictError, ForbiddenError, NotFoundError } from '@/server/errors';
import {
  type TenantFixture,
  createContainer,
  createSite,
  createTenantFixture,
  customerActor,
  staffActor,
} from '@tests/factories';
import { expectMatrix, lastAudit } from './helpers';

let f: TenantFixture;
const sa = staffActor('superadmin');

beforeAll(async () => {
  f = await createTenantFixture();
});

describe('siteService – Anlegen, Ändern, Lesen', () => {
  it('legt einen Standort an und schreibt Audit mit Snapshot', async () => {
    const site = await siteService.create(
      sa,
      createSiteInputSchema.parse({ code: 'ham1', name: 'Hamburg 1', city: 'Hamburg' }),
    );
    expect(site).toMatchObject({
      code: 'HAM1',
      name: 'Hamburg 1',
      city: 'Hamburg',
      deletedAt: null,
    });
    const entry = await lastAudit('site', site.id, 'site.create');
    expect(entry).toMatchObject({
      entityLabel: 'HAM1 – Hamburg 1',
      siteId: site.id,
      actorUserId: sa.userId,
    });
    expect(entry?.diff).toMatchObject({ created: { code: 'HAM1' } });
  });

  it('doppelter Code ⇒ duplicate', async () => {
    await expect(siteService.create(sa, { code: 'FRA1', name: 'Doppelt' })).rejects.toMatchObject({
      code: 'duplicate',
      details: { field: 'code' },
    });
  });

  it('Update schreibt nur die Differenz ins Audit; ohne Änderung kein Eintrag', async () => {
    const site = await siteService.create(sa, { code: 'UPD1', name: 'Alt' });
    const updated = await siteService.update(sa, site.id, { name: 'Neu', city: 'Köln' });
    expect(updated).toMatchObject({ name: 'Neu', city: 'Köln' });
    const entry = await lastAudit('site', site.id, 'site.update');
    expect(entry?.diff).toEqual({ name: ['Alt', 'Neu'], city: [null, 'Köln'] });

    const again = await siteService.update(sa, site.id, { name: 'Neu' });
    expect(again.name).toBe('Neu');
    const entries = await lastAudit('site', site.id, 'site.update');
    expect(entries?.id).toBe(entry?.id);
  });

  it('list: Suche, Keyset-Paginierung, listAll', async () => {
    for (const code of ['PG1', 'PG2', 'PG3'])
      await siteService.create(sa, { code, name: `Seite ${code}` });
    const first = await siteService.list(sa, { q: 'Seite PG', limit: 2 });
    expect(first.items.map((s) => s.code)).toEqual(['PG1', 'PG2']);
    expect(first.nextCursor).not.toBeNull();
    const second = await siteService.list(sa, {
      q: 'Seite PG',
      limit: 2,
      cursor: first.nextCursor!,
    });
    expect(second.items.map((s) => s.code)).toEqual(['PG3']);
    expect(second.nextCursor).toBeNull();
    expect((await siteService.listAll(sa)).map((s) => s.code)).toContain('PG2');
  });

  it('Standort-Scope sieht nur den eigenen Standort', async () => {
    const op = staffActor('operator', { siteId: f.siteA.id });
    expect((await siteService.list(op, { limit: 50 })).items.map((s) => s.code)).toEqual(['FRA1']);
    await expect(siteService.get(op, f.siteB.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(siteService.get(op, f.siteA.id)).resolves.toMatchObject({ code: 'FRA1' });
  });
});

describe('siteService – Soft-Delete', () => {
  it('löscht, verbirgt, stellt wieder her; Code ist nach dem Löschen wieder vergebbar', async () => {
    const site = await siteService.create(sa, { code: 'DEL1', name: 'Löschen' });
    await siteService.remove(sa, site.id);

    await expect(siteService.get(staffActor('operator'), site.id)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(siteService.update(sa, site.id, { name: 'x' })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect((await siteService.list(sa, { limit: 500 })).items.map((s) => s.id)).not.toContain(
      site.id,
    );
    expect(
      (await siteService.list(sa, { limit: 500, includeDeleted: true })).items.map((s) => s.id),
    ).toContain(site.id);
    expect(await lastAudit('site', site.id, 'site.delete')).toBeDefined();

    // Code wieder vergebbar …
    const second = await siteService.create(sa, { code: 'DEL1', name: 'Neu' });
    // … dann ist Wiederherstellen des alten Eintrags ein Konflikt
    await expect(siteService.restore(sa, site.id)).rejects.toMatchObject({ code: 'duplicate' });
    await siteService.remove(sa, second.id);
    const restored = await siteService.restore(sa, site.id);
    expect(restored.deletedAt).toBeNull();
    expect(await lastAudit('site', site.id, 'site.restore')).toBeDefined();
    await expect(siteService.restore(sa, site.id)).rejects.toMatchObject({ code: 'conflict' });
  });

  it('Löschen abgelehnt mit Prefixen, VLANs oder VPN-Tunneln', async () => {
    await expect(siteService.remove(sa, f.siteA.id)).rejects.toMatchObject({
      code: 'conflict',
      details: { blockedBy: { prefixes: expect.any(Number), vlans: 1 } },
    });

    const withPrefix = await createSite();
    await createContainer('172.16.0.0/16', { siteId: withPrefix.id });
    await expect(siteService.remove(sa, withPrefix.id)).rejects.toBeInstanceOf(ConflictError);

    const a = await createSite();
    const b = await createSite();
    await getDb()
      .insert(vpnTunnels)
      .values({ name: 'T1', type: 'wireguard', siteAId: a.id, siteBId: b.id });
    await expect(siteService.remove(sa, a.id)).rejects.toMatchObject({
      details: { blockedBy: { tunnels: 1 } },
    });
    await expect(siteService.remove(sa, b.id)).rejects.toBeInstanceOf(ConflictError);
  });
});

describe('siteService – Rechte (Matrix Zeilen 1 und 2)', () => {
  it('Zeile 1 – lesen: alle Betreiberrollen, Kunden 403', async () => {
    const { results, expected } = await expectMatrix('site.read', f.customerA.id, (actor) =>
      siteService.get(actor, f.siteA.id),
    );
    expect(results).toEqual(expected);
    expect(results.customer_admin).toBe('forbidden');
  });

  it('Zeile 2 – schreiben: nur Superadmin und Netzadmin (global)', async () => {
    const { results, expected } = await expectMatrix('site.write', f.customerA.id, (actor, role) =>
      siteService.create(actor, {
        code: `M-${role}`.toUpperCase().slice(0, 16).replace(/_/g, '-'),
        name: 'm',
      }),
    );
    expect(results).toEqual(expected);
    expect(results).toMatchObject({
      superadmin: 'allowed',
      netadmin: 'allowed',
      operator: 'forbidden',
      readonly: 'forbidden',
    });
  });

  it('Zeile 2 – Netzadmin mit Standort-Scope ändert/legt keine Standorte an', async () => {
    const na = staffActor('netadmin', { siteId: f.siteA.id });
    await expect(siteService.update(na, f.siteA.id, { name: 'x' })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(siteService.create(na, { code: 'NEU', name: 'x' })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(siteService.remove(na, f.siteA.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(siteService.restore(na, f.siteA.id)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('Kundenakteure: 403 für alle Funktionen', async () => {
    const ka = customerActor('customer_admin', f.customerA.id);
    await expect(siteService.list(ka, { limit: 10 })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(siteService.listAll(ka)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(siteService.get(ka, f.siteA.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(siteService.update(ka, f.siteA.id, { name: 'x' })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(siteService.remove(ka, f.siteA.id)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('API-Token mit Nur-Lese-Recht darf nicht schreiben', async () => {
    const { asApiToken } = await import('@tests/factories');
    const token = asApiToken(staffActor('superadmin'), { readOnly: true });
    await expect(siteService.create(token, { code: 'TOK', name: 'x' })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(siteService.get(token, f.siteA.id)).resolves.toBeDefined();
  });
});
