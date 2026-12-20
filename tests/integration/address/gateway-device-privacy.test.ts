/**
 * Gateway-Zeilen tragen den Routernamen (`device`) als Hostname. Kunden sehen Gateways nur mit
 * Adresse, Rolle, Gruppe und Standardroute – der Gerätename darf sie über keinen Weg erreichen:
 * weder über die Adressliste noch über die Suche noch über den CSV-Export.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { addressCustomerDtoSchema } from '@/server/contracts/addresses';
import { exportQuerySchema } from '@/server/contracts/import-export';
import { searchQuerySchema } from '@/server/contracts/search';
import { addressService } from '@/server/services/address';
import { assignmentService } from '@/server/services/assignment';
import { exportService } from '@/server/services/export';
import { networkService } from '@/server/services/network';
import { searchService } from '@/server/services/search';
import {
  type TenantFixture,
  createTenantFixture,
  customerActor,
  staffActor,
} from '@tests/factories';
import { gw, networkInput, settings } from '../network/support';

const DEVICE = 'core-rt-geheim';
const sa = staffActor('superadmin');
let f: TenantFixture;
let networkId: number;
const customers = () =>
  (['customer_admin', 'customer_user', 'readonly'] as const).map((role) =>
    customerActor(role, f.customerA.id),
  );

beforeAll(async () => {
  f = await createTenantFixture();
  const network = await networkService.createNetwork(
    sa,
    networkInput('10.1.50.0/24', {
      siteId: f.siteA.id,
      reason: 'Test: Gateway mit Gerätename',
      settings: settings({ gateways: [gw('10.1.50.1', { device: DEVICE, isDefaultRoute: true })] }),
    }),
  );
  networkId = network.prefix.id;
  await assignmentService.assignPrefix(sa, networkId, { customerId: f.customerA.id });
  await addressService.create(sa, networkId, {
    address: '10.1.50.10',
    status: 'assigned',
    hostname: 'web.kunde-a.test',
  });
});

describe('Gerätename eines Gateways bleibt für Kunden intern', () => {
  it('Betreiber sehen ihn als Hostname der Gateway-Zeile', async () => {
    const rows = (await addressService.listInNetwork(sa, networkId, { limit: 50 })).items;
    expect(rows.find((r) => r.address === '10.1.50.1')).toMatchObject({
      status: 'gateway',
      hostname: DEVICE,
    });
    const hits = (await searchService.search(sa, searchQuerySchema.parse({ q: DEVICE }))).hits;
    expect(hits.map((h) => h.label)).toContain('10.1.50.1');
  });

  it('Adressliste, Tabellenansicht und Einzelabruf: Gateway-Zeile ohne Hostname', async () => {
    for (const actor of customers()) {
      const rows = (await addressService.listInNetwork(actor, networkId, { limit: 50 })).items;
      const gateway = rows.find((r) => r.address === '10.1.50.1')!;
      expect(gateway).toMatchObject({
        status: 'gateway',
        gatewayRole: 'primary',
        hostname: null,
        description: null,
        mac: null,
        locked: true,
      });
      addressCustomerDtoSchema.strict().parse(gateway);
      // Eigene Adressen behalten ihren Hostnamen.
      expect(rows.find((r) => r.address === '10.1.50.10')?.hostname).toBe('web.kunde-a.test');

      const view = await addressService.networkView(actor, networkId, { limit: 500 });
      expect(JSON.stringify(view)).not.toContain(DEVICE);
      expect(JSON.stringify(await addressService.get(actor, gateway.id))).not.toContain(DEVICE);
      expect(JSON.stringify(await networkService.get(actor, networkId))).not.toContain(DEVICE);
    }
  });

  it('Suche: nicht über den Gerätenamen auffindbar; über die Adresse ohne Zusatz', async () => {
    for (const actor of customers()) {
      for (const q of [DEVICE, 'core-rt', 'geheim']) {
        const result = await searchService.search(actor, searchQuerySchema.parse({ q }));
        expect(result.hits, q).toEqual([]);
      }
      const byAddress = await searchService.search(
        actor,
        searchQuerySchema.parse({ q: '10.1.50.1' }),
      );
      // Treffer: die Adresse selbst (ohne Zusatz) und das Netz, das sie enthält.
      const addresses = byAddress.hits.filter((hit) => hit.type === 'address');
      expect(addresses).toHaveLength(1);
      expect(addresses[0]).toMatchObject({ label: '10.1.50.1', sublabel: null });
      expect(JSON.stringify(byAddress)).not.toContain(DEVICE);
    }
  });

  it('CSV-Export: Gateway-Zeile ohne Hostname', async () => {
    for (const actor of customers()) {
      const result = await exportService.export(actor, 'addresses', exportQuerySchema.parse({}));
      const text = await new Response(result.stream).text();
      expect(text).toContain('10.1.50.1;');
      expect(text).toContain('web.kunde-a.test');
      expect(text).not.toContain(DEVICE);
    }
  });
});
