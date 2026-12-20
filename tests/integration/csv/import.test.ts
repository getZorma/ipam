import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import { auditLog, importJobs } from '@/server/db/schema';
import { importOptionsSchema } from '@/server/contracts/import-export';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  PayloadTooLargeError,
  ReauthRequiredError,
  ValidationError,
} from '@/server/errors';
import { expireImportJobsNow, importService } from '@/server/services/import';
import { addressService } from '@/server/services/address';
import { networkService } from '@/server/services/network';
import { prefixService } from '@/server/services/prefix';
import {
  type TenantFixture,
  actorsForMatrix,
  createAddress,
  createTenantFixture,
  createUser,
  customerActor,
  staffActor,
} from '@tests/factories';

// Die Fachservices gehören anderen Paketen – hier zählt, WAS der Import an sie weitergibt.
vi.mock('@/server/services/address', () => ({
  addressService: { create: vi.fn(), update: vi.fn() },
}));
vi.mock('@/server/services/prefix', () => ({ prefixService: { createContainer: vi.fn() } }));
vi.mock('@/server/services/network', () => ({ networkService: { createNetwork: vi.fn() } }));

let fx: TenantFixture;
let userId: number;
const options = (extra: Record<string, unknown> = {}) => importOptionsSchema.parse(extra);
const upload = (text: string, filename = 'import.csv') => ({
  filename,
  content: new TextEncoder().encode(text),
});

const admin = () => staffActor('superadmin', { userId });

beforeAll(async () => {
  fx = await createTenantFixture();
  userId = (await createUser()).id;
});

beforeEach(() => {
  vi.mocked(addressService.create)
    .mockReset()
    .mockResolvedValue({} as never);
  vi.mocked(addressService.update)
    .mockReset()
    .mockResolvedValue({} as never);
  vi.mocked(prefixService.createContainer)
    .mockReset()
    .mockResolvedValue({} as never);
  vi.mocked(networkService.createNetwork)
    .mockReset()
    .mockResolvedValue({} as never);
});

const ADDRESS_CSV = [
  'address;status;hostname;description',
  '10.1.1.20;assigned;new-host;neu', // ok
  '10.1.1.10;assigned;dup;', // vorhanden ⇒ Konflikt
  '10.1.1.1;reserved;;', // Gateway ⇒ gateway_protected
  '10.1.1.300;;;', // ungültig
  '192.0.2.1;;;', // kein Netz
  '10.1.1.21;gateway;;', // Status gateway verboten
  '10.1.1.20;assigned;again;', // doppelt in der Datei
].join('\n');

describe('Adressimport – Probelauf', () => {
  it('berichtet je Zeile und schreibt nichts außer dem Job', async () => {
    const job = await importService.validate(admin(), 'addresses', upload(ADDRESS_CSV), options());
    expect(job.status).toBe('validated');
    expect(job.stats).toEqual({ total: 7, ok: 1, errors: 4, conflicts: 2 });
    const byLine = Object.fromEntries(job.report.map((r) => [r.line, r]));
    expect(byLine[1]).toMatchObject({ result: 'ok', label: '10.1.1.20' });
    expect(byLine[2]).toMatchObject({ result: 'conflict', code: 'address_in_use' });
    expect(byLine[3]).toMatchObject({ result: 'error', code: 'gateway_protected' });
    expect(byLine[4]).toMatchObject({ result: 'error', code: 'validation_failed' });
    expect(byLine[5]).toMatchObject({ result: 'error', code: 'not_found' });
    expect(byLine[6]).toMatchObject({ result: 'error', code: 'gateway_protected' });
    expect(byLine[7]).toMatchObject({ result: 'conflict', code: 'duplicate' });
    expect(addressService.create).not.toHaveBeenCalled();
    const [row] = await getDb().select().from(importJobs).where(eq(importJobs.id, job.id));
    expect(row?.payload).toBeTruthy();
  });

  it('lehnt unbekannte Spalten und fehlende Pflichtspalte ab', async () => {
    await expect(
      importService.validate(admin(), 'addresses', upload('address;foo\n10.1.1.20;x'), options()),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      importService.validate(admin(), 'addresses', upload('hostname\nx'), options()),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('begrenzt auf 10 000 Zeilen und 5 MB', async () => {
    const many = `address\n${'10.1.1.20\n'.repeat(10_001)}`;
    await expect(
      importService.validate(admin(), 'addresses', upload(many), options()),
    ).rejects.toBeInstanceOf(PayloadTooLargeError);
  });

  it('Zieladresse im Zielnetz erzwingen (networkId)', async () => {
    const job = await importService.validate(
      admin(),
      'addresses',
      upload('address\n10.1.1.20\n10.1.2.20'),
      options({ networkId: fx.netA.id }),
    );
    expect(job.report.map((r) => [r.result, r.code])).toEqual([
      ['ok', null],
      ['error', 'address_outside_network'],
    ]);
  });
});

describe('Adressimport – Übernehmen', () => {
  it('lehnt ab, solange Fehler oder Konflikte bestehen – und schreibt nichts', async () => {
    const actor = admin();
    const job = await importService.validate(actor, 'addresses', upload(ADDRESS_CSV), options());
    await expect(importService.commit(actor, job.id, { skipInvalid: false })).rejects.toMatchObject(
      { code: 'import_not_committable' },
    );
    expect(addressService.create).not.toHaveBeenCalled();
  });

  it('übernimmt mit skipInvalid nur die fehlerfreien Zeilen über den Adress-Service', async () => {
    const actor = admin();
    const job = await importService.validate(actor, 'addresses', upload(ADDRESS_CSV), options());
    const done = await importService.commit(actor, job.id, { skipInvalid: true });
    expect(done.status).toBe('committed');
    expect(addressService.create).toHaveBeenCalledTimes(1);
    expect(addressService.create).toHaveBeenCalledWith(
      actor,
      fx.netA.id,
      expect.objectContaining({ address: '10.1.1.20', hostname: 'new-host', status: 'assigned' }),
    );
    expect(done.report.find((r) => r.line === 1)?.code).toBe('applied');
    const [row] = await getDb().select().from(importJobs).where(eq(importJobs.id, job.id));
    expect(row?.payload).toBeNull();
    const audit = await getDb()
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'import.committed'));
    expect(audit.at(-1)).toMatchObject({ entityType: 'import_job', entityId: job.id });
    // zweites Übernehmen ist nicht möglich
    await expect(importService.commit(actor, job.id, { skipInvalid: true })).rejects.toBeInstanceOf(
      ConflictError,
    );
  });

  it('prüft vor dem Übernehmen erneut: Konflikt seit dem Probelauf ⇒ nichts geschrieben', async () => {
    const actor = admin();
    const job = await importService.validate(
      actor,
      'addresses',
      upload('address;hostname\n10.1.2.77;x'),
      options(),
    );
    await createAddress(fx.netB.id, '10.1.2.77', { hostname: 'weggeschnappt' });
    await expect(importService.commit(actor, job.id, { skipInvalid: false })).rejects.toMatchObject(
      { code: 'import_not_committable' },
    );
    expect(addressService.create).not.toHaveBeenCalled();
  });

  it('Fehler des Services ⇒ Job failed, Bericht nennt die Zeile', async () => {
    const actor = admin();
    const job = await importService.validate(
      actor,
      'addresses',
      upload('address\n10.1.2.80\n10.1.2.81'),
      options(),
    );
    const { ConflictError: Conflict } = await import('@/server/errors');
    vi.mocked(addressService.create)
      .mockResolvedValueOnce({} as never)
      .mockRejectedValueOnce(new Conflict('address_in_use'));
    const done = await importService.commit(actor, job.id, { skipInvalid: false });
    expect(done.status).toBe('failed');
    expect(done.report.map((r) => r.code)).toEqual(['applied', 'address_in_use']);
  });

  it('updateExisting aktualisiert vorhandene Adressen mit Version; Gateways bleiben geschützt', async () => {
    const actor = admin();
    const job = await importService.validate(
      actor,
      'addresses',
      upload('address;hostname\n10.1.1.10;renamed\n10.1.1.1;x'),
      options({ updateExisting: true }),
    );
    expect(job.report.map((r) => r.code)).toEqual([null, 'gateway_protected']);
    await importService.commit(actor, job.id, { skipInvalid: true });
    expect(addressService.update).toHaveBeenCalledWith(
      actor,
      fx.addressA.id,
      expect.objectContaining({ hostname: 'renamed', version: fx.addressA.version }),
    );
    expect(addressService.create).not.toHaveBeenCalled();
  });
});

describe('Adressimport – Kunden und Rechte', () => {
  it('Kunde importiert nur in eigenen Netzen und nur Kundenfelder', async () => {
    const actor = customerActor('customer_admin', fx.customerA.id, { userId });
    await expect(
      importService.validate(
        actor,
        'addresses',
        upload('address;staff_locked\n10.1.1.40;true'),
        options(),
      ),
    ).rejects.toBeInstanceOf(ValidationError);
    const job = await importService.validate(
      actor,
      'addresses',
      upload('address;hostname\n10.1.1.40;mine\n10.1.2.40;theirs\n10.1.3.10;shared'),
      options(),
    );
    expect(job.report.map((r) => [r.result, r.code])).toEqual([
      ['ok', null],
      ['error', 'not_found'], // Netz von Kunde B ist unsichtbar
      ['error', 'forbidden'], // geteiltes Netz: kein Import
    ]);
  });

  it('Kunde darf vom Betrieb gesperrte Adressen nicht aktualisieren (staff_locked)', async () => {
    await createAddress(fx.netA.id, '10.1.1.60', { staffLocked: true });
    const actor = customerActor('customer_admin', fx.customerA.id, { userId });
    const job = await importService.validate(
      actor,
      'addresses',
      upload('address;hostname\n10.1.1.60;x'),
      options({ updateExisting: true }),
    );
    expect(job.report[0]).toMatchObject({ result: 'error', code: 'staff_locked' });
  });

  it('Kunde sieht im DHCP-Bereich keine Importmöglichkeit', async () => {
    const { createDhcpRange } = await import('@tests/factories');
    await createDhcpRange(fx.netA.id, '10.1.1.100', '10.1.1.120');
    const actor = customerActor('customer_admin', fx.customerA.id, { userId });
    const job = await importService.validate(
      actor,
      'addresses',
      upload('address\n10.1.1.110'),
      options(),
    );
    expect(job.report[0]).toMatchObject({ code: 'address_in_dhcp_range' });
  });

  it('Jobs sehen nur Ersteller und Superadmin', async () => {
    const owner = staffActor('netadmin', { userId });
    const job = await importService.validate(
      owner,
      'addresses',
      upload('address\n10.1.1.90'),
      options(),
    );
    const other = staffActor('netadmin', { userId: (await createUser()).id });
    await expect(importService.get(other, job.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      importService.commit(other, job.id, { skipInvalid: false }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect((await importService.get(staffActor('superadmin'), job.id)).id).toBe(job.id);
  });

  it('Matrix Zeilen 25/26: Rechte je Rolle', async () => {
    const actors = actorsForMatrix({ customerId: fx.customerA.id });
    const allowedAddresses = new Set(['superadmin', 'netadmin', 'operator', 'customer_admin']);
    const allowedPrefixes = new Set(['superadmin', 'netadmin']);
    for (const [role, base] of Object.entries(actors)) {
      const actor = { ...base, userId };
      const addresses = importService.validate(
        actor,
        'addresses',
        upload('address\n10.1.1.91'),
        options(),
      );
      if (allowedAddresses.has(role)) await expect(addresses, role).resolves.toBeTruthy();
      else await expect(addresses, role).rejects.toBeInstanceOf(ForbiddenError);

      const prefixesCsv = upload('cidr\n10.9.0.0/16');
      const prefixes = importService.validate(actor, 'prefixes', prefixesCsv, options());
      if (allowedPrefixes.has(role)) await expect(prefixes, role).resolves.toBeTruthy();
      else await expect(prefixes, role).rejects.toBeInstanceOf(ForbiddenError);
    }
  });
});

describe('Prefiximport', () => {
  const PREFIX_CSV = [
    'cidr;kind;name;site_code;gateways;dhcp_ranges',
    '10.50.0.0/16;container;Neu;;;',
    '10.50.1.0/24;network;LAN;FRA1;10.50.1.1@primary;10.50.1.100-10.50.1.200',
    '10.1.1.0/24;network;gibt es;;;', // vorhanden
    '10.1.1.128/25;container;in Netz;;;', // innerhalb eines Netzes
    '10.2.0.0/15;network;überlappt;;;', // enthält Bestand
    '10.50.9.0/24;network;Standort fehlt;XXX;;',
  ].join('\n');

  it('Probelauf meldet Dubletten, Überlappungen und fehlende Standorte', async () => {
    const job = await importService.validate(
      admin(),
      'prefixes',
      upload(PREFIX_CSV),
      options({ reason: 'Migration aus Altsystem' }),
    );
    expect(job.report.map((r) => r.code)).toEqual([
      null,
      null,
      'duplicate',
      'prefix_parent_is_network',
      'prefix_overlap',
      'not_found',
    ]);
    expect(prefixService.createContainer).not.toHaveBeenCalled();
  });

  it('Gateway-Spalten verlangen Begründung und das Recht network.gateways', async () => {
    const csv = 'cidr;kind;gateways\n10.60.1.0/24;network;10.60.1.1@primary';
    const noReason = await importService.validate(admin(), 'prefixes', upload(csv), options());
    expect(noReason.report[0]).toMatchObject({ result: 'error', code: 'validation_failed' });

    const actor = staffActor('netadmin', { userId });
    // netadmin besitzt network.gateways laut Matrix – ohne Recht wäre die Zeile `forbidden`.
    const withReason = await importService.validate(
      actor,
      'prefixes',
      upload(csv),
      options({ reason: 'Neues Kundennetz' }),
    );
    expect(withReason.report[0]?.result).toBe('ok');

    const outside = await importService.validate(
      admin(),
      'prefixes',
      upload('cidr;kind;gateways\n10.60.2.0/24;network;10.99.9.1@primary'),
      options({ reason: 'Neues Kundennetz' }),
    );
    expect(outside.report[0]).toMatchObject({ code: 'address_outside_network' });
  });

  it('übernimmt Container vor Netzen über die Fachservices; Gateway-Import verlangt frische Anmeldung', async () => {
    const csv = [
      'cidr;kind;name;gateways',
      '10.70.1.0/24;network;LAN;10.70.1.1@primary',
      '10.70.0.0/16;container;Oben;',
    ].join('\n');
    const stale = staffActor('superadmin', { userId, reauthAt: null });
    const job = await importService.validate(
      stale,
      'prefixes',
      upload(csv),
      options({ reason: 'Migration aus Altsystem' }),
    );
    await expect(
      importService.commit(stale, job.id, { skipInvalid: false }),
    ).rejects.toBeInstanceOf(ReauthRequiredError);
    expect(prefixService.createContainer).not.toHaveBeenCalled();
    expect(networkService.createNetwork).not.toHaveBeenCalled();

    const fresh = staffActor('superadmin', { userId });
    const done = await importService.commit(fresh, job.id, { skipInvalid: false });
    expect(done.status).toBe('committed');
    const containerOrder = vi.mocked(prefixService.createContainer).mock.invocationCallOrder[0]!;
    const networkOrder = vi.mocked(networkService.createNetwork).mock.invocationCallOrder[0]!;
    expect(containerOrder).toBeLessThan(networkOrder);
    expect(networkService.createNetwork).toHaveBeenCalledWith(
      fresh,
      expect.objectContaining({
        cidr: '10.70.1.0/24',
        reason: 'Migration aus Altsystem',
        settings: expect.objectContaining({
          gateways: [expect.objectContaining({ address: '10.70.1.1', role: 'primary' })],
        }),
      }),
    );
  });
});

describe('Ablauf', () => {
  it('der Expiry-Job lässt nicht übernommene Jobs ablaufen und leert die Nutzdaten', async () => {
    const actor = admin();
    const job = await importService.validate(
      actor,
      'addresses',
      upload('address\n10.1.1.95'),
      options(),
    );
    await getDb()
      .update(importJobs)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(importJobs.id, job.id));
    await expect(importService.commit(actor, job.id, { skipInvalid: false })).rejects.toMatchObject(
      {
        code: 'import_not_committable',
      },
    );
    const { expired } = await expireImportJobsNow();
    expect(expired).toBeGreaterThanOrEqual(1);
    const [row] = await getDb().select().from(importJobs).where(eq(importJobs.id, job.id));
    expect(row).toMatchObject({ status: 'expired', payload: null });
  });
});
