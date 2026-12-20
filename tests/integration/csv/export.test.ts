import { parse } from 'csv-parse/sync';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { formatAddress, parseAddress } from '@/lib/ip';
import { ipToBuffer } from '@/server/db/binary';
import { getDb } from '@/server/db/client';
import { assignmentHistory, auditLog, ipAddresses } from '@/server/db/schema';
import type { ExportKind } from '@/server/contracts/import-export';
import { exportQuerySchema } from '@/server/contracts/import-export';
import { ForbiddenError, NotFoundError } from '@/server/errors';
import { exportService } from '@/server/services/export';
import {
  type TenantFixture,
  actorsForMatrix,
  createAddress,
  createNetwork,
  createTenantFixture,
  customerActor,
  staffActor,
} from '@tests/factories';

let fx: TenantFixture;

beforeAll(async () => {
  fx = await createTenantFixture();
});

async function download(
  actor: Parameters<typeof exportService.export>[0],
  kind: ExportKind,
  query: Record<string, unknown> = {},
) {
  const result = await exportService.export(actor, kind, exportQuerySchema.parse(query));
  // `Response.text()` würde das BOM verschlucken – wir wollen die Rohbytes prüfen.
  const text = Buffer.from(await new Response(result.stream).arrayBuffer()).toString('utf8');
  return { text, filename: result.filename };
}

function rows(text: string, delimiter = ';') {
  return parse(text, { bom: true, delimiter, columns: true }) as Record<string, string>[];
}

describe('Export', () => {
  it('liefert UTF-8 mit BOM, Semikolon und Kopfzeile; Betreiber sehen alle Adressen samt interner Felder', async () => {
    const { text, filename } = await download(staffActor('superadmin'), 'addresses');
    expect(text.startsWith('﻿')).toBe(true);
    expect(filename).toMatch(/^addresses-\d{4}-\d{2}-\d{2}\.csv$/);
    const data = rows(text);
    expect(Object.keys(data[0]!)).toContain('internal_note');
    expect(data.map((r) => r.address)).toEqual(
      expect.arrayContaining(['10.1.1.1', '10.1.1.10', '10.1.2.10', '10.1.3.30']),
    );
    expect(data.find((r) => r.address === '10.1.3.30')).toMatchObject({
      staff_locked: 'true',
      internal_note: 'nur intern',
    });
    // IPv4 vor IPv6, aufsteigend
    const order = data.map((r) => r.address);
    expect(order.indexOf('10.1.1.1')).toBeLessThan(order.indexOf('10.1.1.10'));
  });

  it('unterstützt das Komma als Trennzeichen', async () => {
    const { text } = await download(staffActor('readonly'), 'addresses', { delimiter: ',' });
    expect(text.split('\r\n')[0]).toContain('address,network,status');
    expect(rows(text, ',').length).toBeGreaterThan(3);
  });

  it('entschärft CSV-Injection in Zellen', async () => {
    await createAddress(fx.netSiteB.id, '10.2.1.50', {
      hostname: 'evil',
      description: '=HYPERLINK("http://evil.test","x")',
      internalNote: '@SUM(1+1)',
    });
    const { text } = await download(staffActor('superadmin'), 'addresses');
    const row = rows(text).find((r) => r.address === '10.2.1.50')!;
    expect(row.description).toBe(`'=HYPERLINK("http://evil.test","x")`);
    expect(row.internal_note).toBe("'@SUM(1+1)");
    // keine Zelle der Datei beginnt mit einem Formelzeichen
    for (const record of rows(text)) {
      for (const value of Object.values(record)) expect(value).not.toMatch(/^[=+\-@\t\r]/);
    }
  });

  it('Kunde A sieht nur eigene Adressen und nur die Kundenspalten', async () => {
    const actor = customerActor('customer_admin', fx.customerA.id);
    const { text } = await download(actor, 'addresses');
    const data = rows(text);
    expect(Object.keys(data[0]!)).toEqual([
      'address',
      'network',
      'status',
      'hostname',
      'description',
      'mac',
    ]);
    const addresses = data.map((r) => r.address);
    expect(addresses).toEqual(expect.arrayContaining(['10.1.1.1', '10.1.1.10', '10.1.3.10']));
    // Kunde B und interne Adressen im geteilten Netz sind unsichtbar
    for (const hidden of ['10.1.2.10', '10.1.3.20', '10.1.3.30', '10.2.1.50']) {
      expect(addresses).not.toContain(hidden);
    }
    expect(text).not.toContain('nur intern');
    expect(text).not.toContain('Kunde B');
  });

  it('Kundenakteure erhalten bei Prefixen keine internen Felder', async () => {
    const actor = customerActor('customer_user', fx.customerA.id);
    const { text } = await download(actor, 'prefixes');
    expect(Object.keys(rows(text)[0]!)).toEqual([
      'cidr',
      'kind',
      'name',
      'description',
      'status',
      'site',
    ]);
    expect(text).not.toContain('Vertrag 4711');
    expect(rows(text).map((r) => r.cidr)).toEqual(
      expect.arrayContaining(['10.1.1.0/24', '10.1.3.0/24', '2001:db8:1::/64']),
    );
    expect(rows(text).map((r) => r.cidr)).not.toContain('10.1.2.0/24');
  });

  it('Kunden-Export gibt es nur für Betreiber', async () => {
    await expect(
      download(customerActor('customer_admin', fx.customerA.id), 'customers'),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const { text } = await download(staffActor('operator'), 'customers');
    expect(rows(text).map((r) => r.name)).toEqual(expect.arrayContaining(['Kunde A', 'Kunde B']));
  });

  it('Betreiber mit Standort-Scope sehen nur ihren Standort und standortlose Objekte', async () => {
    const { text } = await download(staffActor('operator', { siteId: fx.siteB.id }), 'prefixes');
    const cidrs = rows(text).map((r) => r.cidr);
    expect(cidrs).toContain('10.2.1.0/24');
    expect(cidrs).toContain('10.0.0.0/8');
    expect(cidrs).not.toContain('10.1.1.0/24');
  });

  it('Filter „innerhalb von Prefix“: fremde Prefixe sind 404', async () => {
    const own = customerActor('customer_admin', fx.customerA.id);
    const { text } = await download(own, 'addresses', { prefixId: fx.netA.id });
    expect(
      rows(text)
        .map((r) => r.address)
        .sort(),
    ).toEqual(['10.1.1.1', '10.1.1.10']);
    await expect(download(own, 'addresses', { prefixId: fx.netB.id })).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('liefert die Zuweisungshistorie nur für den eigenen Kunden', async () => {
    const start = ipToBuffer(4, parseAddress('10.1.1.0').value);
    const end = ipToBuffer(4, parseAddress('10.1.1.255').value);
    const pad = (rangeText: string, customerId: number) => ({
      customerId,
      targetType: 'prefix' as const,
      family: 4 as const,
      start,
      end,
      rangeText,
      prefixId: fx.netA.id,
      assignedAt: new Date('2026-01-01T00:00:00Z'),
    });
    await getDb()
      .insert(assignmentHistory)
      .values([pad('10.1.1.0/24', fx.customerA.id), pad('10.1.1.0/24', fx.customerB.id)]);
    const mine = rows(
      (await download(customerActor('customer_admin', fx.customerA.id), 'assignments')).text,
    );
    expect(mine).toHaveLength(1);
    expect(Object.keys(mine[0]!)).toEqual(['type', 'range', 'assigned_at', 'released_at']);
    expect(rows((await download(staffActor('superadmin'), 'assignments')).text)).toHaveLength(2);
    // Standort-Scope: Zuweisung eines Netzes am Standort A ist für Standort B unsichtbar
    expect(
      rows((await download(staffActor('operator', { siteId: fx.siteB.id }), 'assignments')).text),
    ).toHaveLength(0);
  });

  it('streamt über mehrere Blöcke ohne Lücken oder Doppelte', async () => {
    const count = 2300;
    const big = await createNetwork('172.16.0.0/16', { name: 'Streaming-Test' });
    const start = parseAddress('172.16.0.0').value;
    await getDb()
      .insert(ipAddresses)
      .values(
        Array.from({ length: count }, (_, i) => {
          const address = { family: 4 as const, value: start + BigInt(i + 1) };
          return {
            family: 4 as const,
            address: ipToBuffer(4, address.value),
            addressText: formatAddress(address),
            prefixId: big.id,
            status: 'assigned' as const,
          };
        }),
      );
    const { text } = await download(staffActor('superadmin'), 'addresses', { q: '172.16.' });
    const data = rows(text);
    expect(data).toHaveLength(count);
    expect(new Set(data.map((r) => r.address)).size).toBe(count);
    const values = data.map((r) => parseAddress(r.address).value);
    expect([...values].sort((a, b) => (a < b ? -1 : 1))).toEqual(values);
  });

  it('schreibt einen Audit-Eintrag je Export', async () => {
    const actor = staffActor('netadmin');
    await download(actor, 'prefixes', { siteId: fx.siteA.id });
    const entries = await getDb()
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'export.created'));
    const last = entries.at(-1)!;
    expect(last).toMatchObject({
      entityType: 'export',
      entityLabel: 'prefixes',
      actorUserId: actor.userId,
    });
    expect(last.diff).toMatchObject({ kind: 'prefixes', filter: { siteId: fx.siteA.id } });
  });
});

describe('Matrix Zeile 24 (CSV-Export)', () => {
  it('alle Rollen dürfen exportieren – Kunden nur ihre eigenen Daten', async () => {
    const actors = actorsForMatrix({ customerId: fx.customerA.id });
    for (const [role, actor] of Object.entries(actors)) {
      const { text } = await download(actor, 'prefixes');
      expect(text.startsWith('﻿'), role).toBe(true);
    }
  });
});
