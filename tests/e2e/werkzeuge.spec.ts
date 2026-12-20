/**
 * CSV-Export, Suche und VPN-Dokumentation (AP-17) – mit den gespeicherten Sessions der Rollen.
 */
import { readFile } from 'node:fs/promises';
import { type Page, expect, test } from '@playwright/test';
import { storageStatePath } from './support/env';
import { apiCall } from './support/http';
import { loadWorld } from './support/seed';

async function download(
  page: Page,
  trigger: () => Promise<void>,
): Promise<{ name: string; text: string }> {
  const [file] = await Promise.all([page.waitForEvent('download'), trigger()]);
  const path = await file.path();
  return { name: file.suggestedFilename(), text: await readFile(path, 'utf8') };
}

test.describe('CSV-Export', () => {
  test.describe('Operator', () => {
    test.use({ storageState: storageStatePath('operator') });

    test('exportiert alle sichtbaren Adressen; Formeln sind entschärft', async ({ page }) => {
      const world = loadWorld();
      // Eine Zelle, die Excel als Formel ausführen würde.
      const created = await apiCall(
        page,
        'POST',
        `/api/v1/networks/${world.networks.internal}/addresses`,
        {
          address: '10.20.3.66',
          hostname: 'formel.intern.example.test',
          description: '=HYPERLINK("http://angreifer.example";"Klick")',
        },
      );
      expect(created.ok(), await created.text()).toBe(true);

      await page.goto('/export');
      await page.getByLabel('Daten').selectOption({ label: 'IP-Adressen' });
      const csv = await download(page, () =>
        page.getByRole('link', { name: 'Exportieren' }).click(),
      );
      expect(csv.name).toMatch(/addresses.*\.csv$/);
      // UTF-8 mit BOM, Semikolon als Trennzeichen, eine Kopfzeile.
      expect(csv.text.charCodeAt(0)).toBe(0xfeff);
      const lines = csv.text.replace(/^﻿/, '').trim().split(/\r?\n/);
      expect(lines[0]).toContain('address;');
      expect(lines.length).toBeGreaterThan(5);
      // Beide Kunden und das interne Netz sind enthalten.
      expect(csv.text).toContain('10.20.1.10');
      expect(csv.text).toContain('web.beta.example.test');
      expect(csv.text).toContain('mgmt.intern.example.test');
      // CSV-Injection: die Zelle beginnt mit einem Hochkomma statt mit `=`.
      const formula = lines.find((line) => line.includes('10.20.3.66'))!;
      expect(formula).toContain(`'=HYPERLINK`);
      expect(formula).not.toMatch(/;"?=HYPERLINK/);

      // Komma als Trennzeichen und der Export der Netze.
      await page.getByLabel('Daten').selectOption({ label: 'Prefixe und Netze' });
      await page.getByLabel('Trennzeichen').selectOption({ label: 'Komma' });
      const prefixes = await download(page, () =>
        page.getByRole('link', { name: 'Exportieren' }).click(),
      );
      expect(prefixes.text).toContain('10.20.1.0/24');
      expect(prefixes.text).toContain('10.20.0.0/16');
      expect(prefixes.text.replace(/^﻿/, '').split(/\r?\n/)[0]).toContain(',');
    });
  });

  test.describe('Kunde-Benutzer', () => {
    test.use({ storageState: storageStatePath('kundeBenutzer') });

    test('exportiert nur die eigenen Daten – ohne interne Spalten', async ({ page }) => {
      await page.goto('/portal/export');
      const addresses = await download(page, () =>
        page.getByRole('button', { name: 'Adressen herunterladen (CSV)' }).click(),
      );
      expect(addresses.text).toContain('10.20.1.10');
      expect(addresses.text).toContain('web.alpha.example.test');
      for (const foreign of ['10.20.2.', '10.20.3.', 'beta', 'Beta', 'intern', 'HYPERLINK']) {
        expect(addresses.text, foreign).not.toContain(foreign);
      }
      const header = addresses.text.replace(/^﻿/, '').split(/\r?\n/)[0]!;
      expect(header).not.toMatch(/internal|staff_locked|customer/);

      const networks = await download(page, () =>
        page.getByRole('button', { name: 'Netze herunterladen (CSV)' }).click(),
      );
      expect(networks.text).toContain('10.20.1.0/24');
      expect(networks.text).not.toContain('10.20.2.0/24');
      expect(networks.text).not.toContain('10.20.0.0/16');

      // Filter auf einen fremden Kunden oder ein fremdes Netz öffnen nichts.
      const world = loadWorld();
      for (const query of [
        `customerId=${world.customers.beta}`,
        `prefixId=${world.networks.beta}`,
        'q=beta',
      ]) {
        const response = await apiCall(page, 'GET', `/api/v1/export/addresses.csv?${query}`);
        const text = await response.text();
        expect(text, query).not.toMatch(/10\.20\.2\.|beta/i);
      }
      // Kunden- und Zuweisungsexport enthalten höchstens den eigenen Kunden.
      for (const kind of ['customers', 'assignments']) {
        const response = await apiCall(page, 'GET', `/api/v1/export/${kind}.csv`);
        expect(await response.text(), kind).not.toMatch(/Beta|K-1002/);
      }
    });
  });
});

test.describe('Suche', () => {
  test.describe('Netzadmin', () => {
    test.use({ storageState: storageStatePath('netadmin') });

    test('findet Adresse, Netz, Kunde und VLAN – über die Kopfzeile und die Suchseite', async ({
      page,
    }) => {
      const world = loadWorld();
      await page.goto('/');
      const box = page.getByRole('combobox', { name: 'Suchbegriff' });
      await box.fill('10.20.1.10');
      const results = page.getByRole('listbox', { name: 'Suche' });
      await expect(results.getByRole('option').first()).toContainText('10.20.1.10');
      await expect(results.getByRole('option').first()).toContainText('web.alpha.example.test');
      await results.getByRole('option').first().click();
      await expect(page).toHaveURL(new RegExp(`/networks/${world.networks.alpha}`));

      await page.goto('/search');
      await page.getByRole('searchbox', { name: 'Suchbegriff' }).fill('alpha');
      await page.getByRole('button', { name: 'Suchen' }).click();
      const hits = page.getByRole('main').getByRole('list');
      await expect(hits.getByRole('link', { name: /Alpha GmbH/ })).toBeVisible();
      await expect(hits.getByRole('link', { name: /10\.20\.1\.0\/24/ })).toBeVisible();
      await expect(hits.getByRole('link', { name: /VLAN 110/ })).toBeVisible();
      await expect(hits.getByRole('link', { name: /web\.alpha\.example\.test/ })).toBeVisible();

      // Betreiber finden auch fremde Mandanten und interne Netze.
      await page.goto('/search?q=beta');
      await expect(page.getByRole('main')).toContainText('Beta AG');
      await page.goto('/search?q=10.20.3.10');
      await expect(page.getByRole('main')).toContainText('mgmt.intern.example.test');
    });
  });

  test.describe('Kunde-Benutzer', () => {
    test.use({ storageState: storageStatePath('kundeBenutzer') });

    test('findet nur eigene Objekte', async ({ page }) => {
      const own = await apiCall(page, 'GET', '/api/v1/search?q=web.alpha');
      expect(own.status()).toBe(200);
      const ownHits = ((await own.json()) as { hits: { href: string; label: string }[] }).hits;
      expect(ownHits.length).toBeGreaterThan(0);
      // Treffer verweisen ins Portal, nicht in die Betreiber-Oberfläche.
      for (const hit of ownHits) expect(hit.href).toMatch(/^\/portal\//);

      for (const q of [
        'beta',
        '10.20.2.10',
        '10.20.2.0/24',
        'K-1002',
        'mgmt',
        '10.20.3.10',
        'Bestand 10.20.0.0/16',
        'BER1',
      ]) {
        const response = await apiCall(page, 'GET', `/api/v1/search?q=${encodeURIComponent(q)}`);
        expect(response.status(), q).toBe(200);
        const { hits } = (await response.json()) as { hits: unknown[] };
        expect(JSON.stringify(hits), q).not.toMatch(/beta|10\.20\.2\.|10\.20\.3\.|mgmt|K-1002/i);
      }
      // Die Suchseite der Betreiber ist für Kunden nicht erreichbar.
      await page.goto('/search?q=beta');
      await expect(page).toHaveURL(/\/portal$/);
    });
  });
});

test.describe('VPN-Tunnel', () => {
  test.describe('Netzadmin', () => {
    test.use({ storageState: storageStatePath('netadmin') });

    test('legt einen Tunnel an; das Transfernetz kommt automatisch aus dem Pool', async ({
      page,
    }) => {
      await page.goto('/vpn');
      await page.getByRole('link', { name: 'Neuer Tunnel' }).click();
      await expect(page.getByRole('heading', { name: 'Neuer Tunnel', level: 1 })).toBeVisible();
      await page.getByLabel('Name', { exact: true }).fill('FRA1-BER1 Backbone');
      await page.getByLabel('Typ').selectOption({ label: 'WireGuard' });
      await page.getByLabel('Standort A').selectOption({ label: 'FRA1 – Frankfurt 1' });
      await page.getByLabel('Standort B').selectOption({ label: 'BER1 – Berlin 1' });
      await expect(page.getByLabel('Vergabe')).toHaveValue(/auto/);
      await page
        .getByLabel('Aufbewahrungsort des Schlüssels')
        .fill('Passwort-Tresor, Eintrag VPN/FRA1-BER1');
      await page
        .getByLabel('Öffentlicher Endpunkt (FQDN oder IP)')
        .first()
        .fill('vpn-fra1.example.test');
      await page
        .getByLabel('Öffentlicher Endpunkt (FQDN oder IP)')
        .last()
        .fill('vpn-ber1.example.test');
      await page.getByRole('button', { name: 'Speichern' }).click();

      await expect(page).toHaveURL(/\/vpn\/tunnels\/\d+$/);
      const main = page.getByRole('main');
      await expect(main).toContainText('FRA1-BER1 Backbone');
      // Erstes /31 aus dem Pool 10.250.0.0/24, je Seite eine Tunnel-IP.
      await expect(main).toContainText('10.250.0.0/31');
      await expect(main).toContainText('10.250.0.0');
      await expect(main).toContainText('10.250.0.1');
      await expect(main).toContainText('vpn-ber1.example.test');

      await page.goto('/vpn');
      const row = page.getByRole('table', { name: 'VPN-Tunnel' }).getByRole('row').filter({
        hasText: 'FRA1-BER1 Backbone',
      });
      await expect(row).toContainText('10.250.0.0/31');
      await expect(row).toContainText('FRA1');
      await expect(row).toContainText('BER1');

      // Das Transfernetz ist ein echtes Netz in der Prefix-Hierarchie.
      const transfer = await apiCall(
        page,
        'GET',
        '/api/v1/prefixes?within=10.250.0.0/24&kind=network',
      );
      expect(await transfer.text()).toContain('10.250.0.0/31');
      // Ein zweiter Tunnel erhält das nächste freie /31.
      const second = await apiCall(page, 'POST', '/api/v1/vpn/tunnels', {
        name: 'FRA1-BER1 Reserve',
        type: 'ipsec_ikev2',
        siteAId: loadWorld().sites.fra,
        siteBId: loadWorld().sites.ber,
        endpoints: { a: {}, b: {} },
      });
      expect(second.status()).toBe(201);
      expect(JSON.stringify(await second.json())).toContain('10.250.0.2/31');
    });
  });

  test.describe('Operator', () => {
    test.use({ storageState: storageStatePath('operator') });

    test('liest die Dokumentation, legt aber keine Tunnel an', async ({ page }) => {
      await page.goto('/vpn');
      await expect(page.getByRole('heading', { name: 'VPN-Tunnel', level: 1 })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Neuer Tunnel' })).toHaveCount(0);
      const world = loadWorld();
      const response = await apiCall(page, 'POST', '/api/v1/vpn/tunnels', {
        name: 'Operator-Tunnel',
        type: 'wireguard',
        siteAId: world.sites.fra,
        siteBId: world.sites.ber,
        endpoints: { a: {}, b: {} },
      });
      expect(response.status()).toBe(403);
    });
  });

  test.describe('Kunde-Admin', () => {
    test.use({ storageState: storageStatePath('kundeAdmin') });

    test('sieht keine VPN-Dokumentation', async ({ page }) => {
      await page.goto('/vpn');
      await expect(page).toHaveURL(/\/portal$/);
      for (const path of ['/api/v1/vpn/tunnels', '/api/v1/vpn/pools', '/api/v1/vpn/conflicts']) {
        expect((await apiCall(page, 'GET', path)).status(), path).toBe(403);
      }
    });
  });
});
