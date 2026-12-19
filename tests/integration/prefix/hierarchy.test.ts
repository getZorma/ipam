/**
 * AP-07 – Hierarchie: Elternsuche, Überlappung, Umhängen, Standort- und Kundenvererbung,
 * Container ändern, Lesen (Liste, Kinder, Vorfahren) – IPv4 und IPv6.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { prefixCustomerDtoSchema, prefixStaffDtoSchema } from '@/server/contracts/prefixes';
import { prefixService } from '@/server/services/prefix';
import {
  createContainer,
  createCustomer,
  createNetwork,
  createSite,
  createVlan,
  customerActor,
  staffActor,
} from '@tests/factories';
import { auditFor, expectCode, parentMap, prefixByCidr, prefixById } from './support/helpers';

vi.mock('@/lib/ip', async (importOriginal) =>
  (await import('./support/ip-lib')).withAlgorithmFallback(await importOriginal<object>()),
);

const admin = staffActor('netadmin');

describe('createContainer – IPv4', () => {
  it('legt Wurzel und Kinder an und findet den nächsten Vorfahren', async () => {
    const root = await prefixService.createContainer(admin, {
      cidr: '10.0.0.0/8',
      status: 'active',
    });
    expect(prefixStaffDtoSchema.strict().parse(root)).toMatchObject({
      cidr: '10.0.0.0/8',
      family: 4,
      prefixLen: 8,
      kind: 'container',
      parentId: null,
      version: 1,
    });

    const deep = await prefixService.createContainer(admin, {
      cidr: '10.20.30.0/24',
      status: 'active',
      name: 'tief',
    });
    expect(deep.parentId).toBe(root.id);

    // Ein neuer Container zwischen Elternteil und bestehendem Kind hängt das Kind um.
    const middle = await prefixService.createContainer(admin, {
      cidr: '10.20.0.0/16',
      status: 'active',
    });
    expect(middle.parentId).toBe(root.id);
    expect((await prefixById(deep.id)).parentId).toBe(middle.id);
    expect(await parentMap(4)).toEqual({
      '10.0.0.0/8': null,
      '10.20.0.0/16': '10.0.0.0/8',
      '10.20.30.0/24': '10.20.0.0/16',
    });

    const reparent = await auditFor(deep.id, 'prefix.reparent');
    expect(reparent).toHaveLength(1);
    expect(reparent[0]!.diff).toEqual({ parentId: [root.id, middle.id] });
    const created = await auditFor(middle.id, 'prefix.create');
    expect(created[0]).toMatchObject({
      actorUserId: admin.userId,
      entityType: 'prefix',
      entityLabel: '10.20.0.0/16',
    });
    expect(created[0]!.diff).toMatchObject({
      created: { cidr: '10.20.0.0/16', adoptedChildren: 1 },
    });
  });

  it('hängt nur die oberste Ebene innerhalb des neuen Blocks um, nicht deren Nachfahren', async () => {
    await prefixService.createContainer(admin, { cidr: '10.40.1.0/24', status: 'active' });
    await prefixService.createContainer(admin, { cidr: '10.40.1.0/25', status: 'active' });
    await prefixService.createContainer(admin, { cidr: '10.40.2.0/24', status: 'active' });
    await prefixService.createContainer(admin, { cidr: '10.41.0.0/24', status: 'active' });
    await prefixService.createContainer(admin, { cidr: '10.40.0.0/16', status: 'active' });
    const map = await parentMap(4);
    expect(map['10.40.0.0/16']).toBe('10.0.0.0/8');
    expect(map['10.40.1.0/24']).toBe('10.40.0.0/16');
    expect(map['10.40.2.0/24']).toBe('10.40.0.0/16');
    expect(map['10.40.1.0/25']).toBe('10.40.1.0/24');
    expect(map['10.41.0.0/24']).toBe('10.0.0.0/8');
  });

  it('lehnt denselben Block ein zweites Mal ab (prefix_overlap)', async () => {
    await expectCode(
      prefixService.createContainer(admin, { cidr: '10.20.0.0/16', status: 'active' }),
      'prefix_overlap',
    );
  });

  it('lehnt Prefixe unterhalb eines Netzes ab – auf jeder Tiefe', async () => {
    const root = (await prefixByCidr('10.0.0.0/8'))!;
    await createNetwork('10.50.0.0/24', { parentId: root.id });
    await expectCode(
      prefixService.createContainer(admin, { cidr: '10.50.0.0/25', status: 'active' }),
      'prefix_parent_is_network',
    );
    await expectCode(
      prefixService.createContainer(admin, { cidr: '10.50.0.128/30', status: 'active' }),
      'prefix_parent_is_network',
    );
    // Ein Container, der das Netz enthält, ist dagegen zulässig und nimmt es auf.
    const above = await prefixService.createContainer(admin, {
      cidr: '10.50.0.0/16',
      status: 'active',
    });
    expect((await prefixByCidr('10.50.0.0/24'))!.parentId).toBe(above.id);
  });

  it('weist ungültige Eingaben mit 400 ab (Host-Bits, unbekannte Felder)', async () => {
    await expectCode(
      prefixService.createContainer(admin, { cidr: '10.0.0.1/8', status: 'active' }),
      'validation_failed',
    );
    await expectCode(
      prefixService.createContainer(admin, {
        cidr: '10.99.0.0/16',
        status: 'active',
        parentId: 1,
      } as never),
      'validation_failed',
    );
    await expectCode(
      prefixService.createContainer(admin, {
        cidr: '10.99.0.0/16',
        status: 'active',
        siteId: 999_999,
      }),
      'validation_failed',
    );
  });
});

describe('createContainer – IPv6', () => {
  it('bildet dieselbe Hierarchie für IPv6 und trennt die Familien', async () => {
    const root = await prefixService.createContainer(admin, {
      cidr: '2001:db8::/32',
      status: 'active',
    });
    const site = await prefixService.createContainer(admin, {
      cidr: '2001:db8:10::/48',
      status: 'active',
    });
    const lan = await prefixService.createContainer(admin, {
      cidr: '2001:db8:10:1::/64',
      status: 'active',
    });
    const middle = await prefixService.createContainer(admin, {
      cidr: '2001:db8:10::/56',
      status: 'active',
    });
    expect(root.family).toBe(6);
    expect(site.parentId).toBe(root.id);
    expect(middle.parentId).toBe(site.id);
    expect((await prefixById(lan.id)).parentId).toBe(middle.id);
    expect(await parentMap(6)).toEqual({
      '2001:db8::/32': null,
      '2001:db8:10::/48': '2001:db8::/32',
      '2001:db8:10::/56': '2001:db8:10::/48',
      '2001:db8:10:1::/64': '2001:db8:10::/56',
    });

    // Kanonische Schreibweise (RFC 5952) – andere Schreibweisen treffen denselben Block.
    await expectCode(
      prefixService.createContainer(admin, {
        cidr: '2001:0DB8:0010:0000::/56',
        status: 'active',
      }),
      'prefix_overlap',
    );
    // ::/0 und 0.0.0.0/0 sind getrennte Adressräume.
    const all6 = await prefixService.createContainer(admin, { cidr: '::/0', status: 'active' });
    expect((await prefixById(root.id)).parentId).toBe(all6.id);
    expect((await prefixByCidr('10.0.0.0/8'))!.parentId).toBeNull();
    const all4 = await prefixService.createContainer(admin, {
      cidr: '0.0.0.0/0',
      status: 'active',
    });
    expect((await prefixByCidr('10.0.0.0/8'))!.parentId).toBe(all4.id);
    expect((await prefixById(all6.id)).parentId).toBeNull();
  });

  it('lehnt Prefixe unterhalb eines IPv6-Netzes ab', async () => {
    const parent = (await prefixByCidr('2001:db8:10::/56'))!;
    await createNetwork('2001:db8:10:2::/64', { parentId: parent.id });
    await expectCode(
      prefixService.createContainer(admin, { cidr: '2001:db8:10:2::/80', status: 'active' }),
      'prefix_parent_is_network',
    );
    await expectCode(
      prefixService.createContainer(admin, { cidr: '2001:db8:10:2::1/128', status: 'active' }),
      'prefix_parent_is_network',
    );
  });
});

describe('Standort und Kunde werden vom Elternteil geerbt', () => {
  let siteA: Awaited<ReturnType<typeof createSite>>;
  let siteB: Awaited<ReturnType<typeof createSite>>;

  beforeAll(async () => {
    siteA = await createSite();
    siteB = await createSite();
  });

  it('erbt den Standort zwingend und lehnt Abweichungen ab', async () => {
    const parent = await prefixService.createContainer(admin, {
      cidr: '172.16.0.0/16',
      status: 'active',
      siteId: siteA.id,
    });
    expect(parent.site).toEqual({ id: siteA.id, code: siteA.code, name: siteA.name });

    const inherited = await prefixService.createContainer(admin, {
      cidr: '172.16.1.0/24',
      status: 'active',
    });
    expect(inherited.site?.id).toBe(siteA.id);
    const explicit = await prefixService.createContainer(admin, {
      cidr: '172.16.2.0/24',
      status: 'active',
      siteId: siteA.id,
    });
    expect(explicit.site?.id).toBe(siteA.id);
    await expectCode(
      prefixService.createContainer(admin, {
        cidr: '172.16.3.0/24',
        status: 'active',
        siteId: siteB.id,
      }),
      'prefix_site_mismatch',
    );
  });

  it('nimmt als Container mit Standort keine Prefixe anderer Standorte auf', async () => {
    await prefixService.createContainer(admin, {
      cidr: '172.20.1.0/24',
      status: 'active',
      siteId: siteA.id,
    });
    await prefixService.createContainer(admin, {
      cidr: '172.20.2.0/24',
      status: 'active',
      siteId: siteB.id,
    });
    await expectCode(
      prefixService.createContainer(admin, {
        cidr: '172.20.0.0/16',
        status: 'active',
        siteId: siteA.id,
      }),
      'prefix_site_mismatch',
    );
    // Standortlos ist zulässig: Kinder behalten ihren Standort.
    const neutral = await prefixService.createContainer(admin, {
      cidr: '172.20.0.0/16',
      status: 'active',
    });
    expect(neutral.site).toBeNull();
    expect((await prefixByCidr('172.20.2.0/24'))!.siteId).toBe(siteB.id);
  });

  it('übernimmt effective_customer_id des Elternteils', async () => {
    const customer = await createCustomer();
    const assigned = await createContainer('172.30.0.0/16', {
      customerId: customer.id,
      parentId: (await prefixByCidr('0.0.0.0/0'))!.id,
    });
    const child = await prefixService.createContainer(admin, {
      cidr: '172.30.5.0/24',
      status: 'active',
    });
    expect(child.parentId).toBe(assigned.id);
    expect(child.customer).toBeNull();
    expect(child.effectiveCustomer).toEqual({ id: customer.id, label: customer.name });
    // Der Kunde sieht den neuen Prefix sofort – als Kunden-DTO ohne interne Felder.
    const seen = await prefixService.get(customerActor('customer_user', customer.id), child.id);
    expect(prefixCustomerDtoSchema.strict().parse(seen)).toMatchObject({
      cidr: '172.30.5.0/24',
      parentId: assigned.id,
    });
  });
});

describe('updateContainer', () => {
  it('ändert nur die angegebenen Felder, erhöht die Version und schreibt die Differenz', async () => {
    const created = await prefixService.createContainer(admin, {
      cidr: '192.168.0.0/16',
      status: 'reserved',
      name: 'alt',
      internalNote: 'intern',
    });
    const updated = await prefixService.updateContainer(admin, created.id, {
      version: created.version,
      name: 'neu',
    });
    // `status` bleibt erhalten, obwohl das Vertragsschema einen Default dafür kennt.
    expect(updated).toMatchObject({
      name: 'neu',
      status: 'reserved',
      internalNote: 'intern',
      version: 2,
      updatedBy: admin.userId,
    });
    const entries = await auditFor(created.id, 'prefix.update');
    expect(entries).toHaveLength(1);
    expect(entries[0]!.diff).toEqual({ name: ['alt', 'neu'] });

    // Keine Änderung ⇒ kein Schreibzugriff, kein Audit-Eintrag.
    const same = await prefixService.updateContainer(admin, created.id, {
      version: 2,
      name: 'neu',
    });
    expect(same.version).toBe(2);
    expect(await auditFor(created.id, 'prefix.update')).toHaveLength(1);
  });

  it('meldet veraltete Versionen und lehnt Netze ab', async () => {
    const created = (await prefixByCidr('192.168.0.0/16'))!;
    await expectCode(
      prefixService.updateContainer(admin, created.id, { version: 1, name: 'x' }),
      'version_conflict',
    );
    const network = await createNetwork('192.168.1.0/24', { parentId: created.id });
    // Es gibt keine generische „Prefix ändern“-Funktion für Netze (A §2.3, Ebene 1).
    await expectCode(
      prefixService.updateContainer(admin, network.id, { version: 1, name: 'x' }),
      'conflict',
    );
    expect((await prefixById(network.id)).name).toBeNull();
    await expectCode(
      prefixService.updateContainer(admin, 999_999, { version: 1, name: 'x' }),
      'not_found',
    );
  });

  it('vererbt einen neu gesetzten Standort an den Teilbaum', async () => {
    const site = await createSite();
    const other = await createSite();
    const vlanOther = await createVlan(other.id);
    const top = await prefixService.createContainer(admin, {
      cidr: '100.64.0.0/16',
      status: 'active',
    });
    const child = await prefixService.createContainer(admin, {
      cidr: '100.64.1.0/24',
      status: 'active',
    });
    const network = await createNetwork('100.64.1.0/26', { parentId: child.id });

    const updated = await prefixService.updateContainer(admin, top.id, {
      version: top.version,
      siteId: site.id,
    });
    expect(updated.site?.id).toBe(site.id);
    expect((await prefixById(child.id)).siteId).toBe(site.id);
    expect((await prefixById(network.id)).siteId).toBe(site.id);
    const [entry] = await auditFor(top.id, 'prefix.update');
    expect(entry!.diff).toEqual({ siteId: [null, site.id], siteInheritedBy: 2 });

    // Ein Kind kann danach nicht auf einen anderen Standort gesetzt werden …
    const childNow = await prefixById(child.id);
    await expectCode(
      prefixService.updateContainer(admin, child.id, {
        version: childNow.version,
        siteId: other.id,
      }),
      'prefix_site_mismatch',
    );
    // … und ein Container nimmt keinen Standort an, wenn darunter Fremdes liegt.
    const mixed = await prefixService.createContainer(admin, {
      cidr: '100.65.0.0/16',
      status: 'active',
    });
    await createNetwork('100.65.1.0/24', { parentId: mixed.id, siteId: other.id });
    await expectCode(
      prefixService.updateContainer(admin, mixed.id, { version: mixed.version, siteId: site.id }),
      'prefix_site_mismatch',
    );
    const vlanBound = await prefixService.createContainer(admin, {
      cidr: '100.66.0.0/16',
      status: 'active',
    });
    await createNetwork('100.66.1.0/24', { parentId: vlanBound.id, vlanId: vlanOther.id });
    await expectCode(
      prefixService.updateContainer(admin, vlanBound.id, {
        version: vlanBound.version,
        siteId: site.id,
      }),
      'prefix_site_mismatch',
    );
  });
});

describe('Lesen', () => {
  it('get liefert Auslastung und Kinderzahl', async () => {
    const root = (await prefixByCidr('10.0.0.0/8'))!;
    const dto = await prefixService.get(admin, root.id);
    expect(dto.childCount).toBeGreaterThan(0);
    expect(dto.usage).toMatchObject({ unit: 'children', total: String(2 ** 24) });
    await expectCode(prefixService.get(admin, 999_999), 'not_found');
  });

  it('children liefert die oberste Ebene bzw. direkte Kinder, sortiert nach Startadresse', async () => {
    const top = await prefixService.children(admin, null);
    expect(top.map((p) => p.cidr)).toEqual(['0.0.0.0/0', '::/0']);
    expect((await prefixService.children(admin, null, { family: 6 })).map((p) => p.cidr)).toEqual([
      '::/0',
    ]);
    const root = (await prefixByCidr('10.0.0.0/8'))!;
    const children = await prefixService.children(admin, root.id, { withUsage: true });
    const cidrs = children.map((p) => p.cidr);
    expect(cidrs).toEqual([...cidrs].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })));
    expect(cidrs).toContain('10.20.0.0/16');
    expect(children.every((p) => p.usage !== undefined)).toBe(true);
    await expectCode(prefixService.children(admin, 999_999), 'not_found');
  });

  it('ancestors liefert die Brotkrumen von der Wurzel bis zum Elternprefix', async () => {
    const leaf = (await prefixByCidr('10.20.30.0/24'))!;
    expect((await prefixService.ancestors(admin, leaf.id)).map((p) => p.cidr)).toEqual([
      '0.0.0.0/0',
      '10.0.0.0/8',
      '10.20.0.0/16',
    ]);
    const leaf6 = (await prefixByCidr('2001:db8:10:1::/64'))!;
    expect((await prefixService.ancestors(admin, leaf6.id)).map((p) => p.cidr)).toEqual([
      '::/0',
      '2001:db8::/32',
      '2001:db8:10::/48',
      '2001:db8:10::/56',
    ]);
  });

  it('list filtert nach Familie, Art, Text, enthaltender Adresse und Block', async () => {
    const page = (query: Record<string, unknown>) =>
      prefixService
        .list(admin, { limit: 500, ...query } as never)
        .then((p) => p.items.map((i) => i.cidr));

    expect((await page({ family: 6 })).every((cidr) => cidr.includes(':'))).toBe(true);
    expect(await page({ kind: 'network', family: 6 })).toEqual(['2001:db8:10:2::/64']);
    expect(await page({ q: 'tief' })).toEqual(['10.20.30.0/24']);
    expect(await page({ q: '%' })).toEqual([]);
    expect(await page({ contains: '10.20.30.77' })).toEqual([
      '0.0.0.0/0',
      '10.0.0.0/8',
      '10.20.0.0/16',
      '10.20.30.0/24',
    ]);
    expect(await page({ contains: '2001:db8:10:1::5' })).toEqual([
      '::/0',
      '2001:db8::/32',
      '2001:db8:10::/48',
      '2001:db8:10::/56',
      '2001:db8:10:1::/64',
    ]);
    expect(await page({ within: '10.40.0.0/16' })).toEqual([
      '10.40.0.0/16',
      '10.40.1.0/24',
      '10.40.1.0/25',
      '10.40.2.0/24',
    ]);
    expect(await page({ parentId: 'root' })).toEqual(['0.0.0.0/0', '::/0']);
    const root = (await prefixByCidr('10.0.0.0/8'))!;
    expect(await page({ parentId: root.id, kind: 'network' })).toEqual([]);
  });

  it('list blättert per Keyset ohne Lücken und Doppelte', async () => {
    const all = (await prefixService.list(admin, { limit: 500 })).items.map((i) => i.cidr);
    const collected: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await prefixService.list(admin, { limit: 4, cursor });
      collected.push(...page.items.map((i) => i.cidr));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(collected).toEqual(all);
    expect(new Set(collected).size).toBe(collected.length);
    await expectCode(
      prefixService.list(admin, { limit: 10, cursor: 'kaputt' }),
      'validation_failed',
    );
  });
});
