/**
 * Kernablauf über alle Rollen (AP-17) – gegen echte Daten, jede Rolle mit eigener Session aus
 * einem echten Passwort-Login:
 *
 *   Netzadmin   Container anlegen → nächstes freies Netz zuteilen → „Netz bearbeiten“ mit zwei
 *               Gateways (Primary + VRRP-VIP), Begründung und Re-Authentifizierung → Adressen
 *               vergeben und bearbeiten → Gateway-Zeile in der Adresspflege nicht änderbar
 *   Operator    weist das Netz dem Kunden zu, pflegt Adressen – legt aber keine Netze an und
 *               ändert keine Gateways
 *   Kunde       sieht im Portal nur seine Netze, Einstellungen nur lesbar, pflegt Adressen,
 *               kann das Netz nicht bearbeiten – auch nicht per URL, API oder Server Action
 *   Leser       sieht alles, ändert nichts
 *
 * Die Schritte bauen aufeinander auf (seriell).
 */
import { type Page, expect, test } from '@playwright/test';
import { ageReauth } from './support/db';
import { PASSWORD, USERS } from './support/env';
import { type CapturedAction, apiCall, captureActions, replayAction } from './support/http';
import { pageFor } from './support/login';
import { loadWorld } from './support/seed';

test.describe.configure({ mode: 'serial' });

const CONTAINER = '10.30.0.0/16';
const NETWORK = '10.30.0.0/24';
const REASON = 'Erstinbetriebnahme des Kundennetzes, Ticket 4711';
const NOT_FOUND_HEADING = 'Nicht gefunden';

let netadmin: Page;
let operator: Page;
let kundeAdmin: Page;
let kundeBenutzer: Page;
let leser: Page;
let networkId: number;
let actions: CapturedAction[] = [];
const world = loadWorld;

const networkPath = () => `/networks/${networkId}`;
/** Zeile einer Adresse – die Zelle trägt die IP, bei gesperrten Zeilen mit vorangestelltem Symbol. */
const addressRow = (page: Page, ip: string) =>
  page.getByRole('row').filter({
    has: page.getByRole('cell', { name: new RegExp(`(^|\\s)${ip.replaceAll('.', '\\.')}$`) }),
  });
const gatewayRow = (page: Page, ip: string) =>
  page.getByRole('row').filter({ hasText: ip }).filter({ hasText: 'Gateway' });

test.beforeAll(async ({ browser }) => {
  netadmin = await pageFor(browser, 'netadmin');
  operator = await pageFor(browser, 'operator');
  kundeAdmin = await pageFor(browser, 'kundeAdmin');
  kundeBenutzer = await pageFor(browser, 'kundeBenutzer');
  leser = await pageFor(browser, 'readonly');
});

test.afterAll(async () => {
  for (const page of [netadmin, operator, kundeAdmin, kundeBenutzer, leser]) {
    await page?.context().close();
  }
});

test.describe('Netzadmin', () => {
  test('legt einen Container an', async () => {
    const page = netadmin;
    await page.goto('/prefixes');
    await page.getByRole('button', { name: 'Container anlegen' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Container anlegen' });
    await dialog.getByLabel('Netzbereich (CIDR)').fill(CONTAINER);
    await dialog.getByLabel('Name').fill('Kernablauf');
    await dialog.getByLabel('Standort').selectOption({ label: 'FRA1 – Frankfurt 1' });
    await dialog.getByRole('button', { name: 'Container anlegen' }).click();
    await expect(dialog).toBeHidden();

    const tree = page.getByRole('region', { name: 'Prefix-Baum' });
    await expect(tree.getByRole('link', { name: CONTAINER, exact: true })).toBeVisible();
  });

  test('teilt das nächste freie Netz zu', async () => {
    const page = netadmin;
    await page.goto('/prefixes');
    await page.getByRole('link', { name: CONTAINER, exact: true }).click();
    await expect(page.getByRole('heading', { name: CONTAINER, level: 1 })).toBeVisible();

    await page.getByRole('button', { name: 'Nächstes freies Netz' }).click();
    const dialog = page.getByRole('dialog', { name: 'Nächstes freies Netz' });
    await dialog.getByLabel('Präfixlänge').fill('24');
    await dialog.getByRole('button', { name: 'Vorschau berechnen' }).click();
    // Erste Lücke im leeren Container.
    await dialog.getByRole('button', { name: `Auswählen ${NETWORK}` }).click();
    await dialog.getByLabel('Name des Netzes').fill('Kernablauf Kundennetz');
    await dialog.getByRole('button', { name: 'Zuteilen' }).click();
    await expect(dialog.getByRole('status')).toContainText(`Netz zugeteilt: ${NETWORK}`);
    await dialog.getByRole('button', { name: 'Schließen' }).click();

    const children = page.getByRole('table', { name: 'Untergeordnete Prefixe' });
    await children.getByRole('link', { name: NETWORK, exact: true }).click();
    await expect(page).toHaveURL(/\/networks\/\d+$/);
    networkId = Number(/\/networks\/(\d+)$/.exec(page.url())![1]);
    await expect(page.getByRole('heading', { name: 'Adressen pflegen', level: 1 })).toBeVisible();
    // Frisch zugeteilt: keine Gateways, keine Adressen.
    await expect(page.getByRole('region', { name: 'Gateways' })).not.toContainText('10.30.0.');
  });

  test('bearbeitet das Netz: zwei Gateways, Begründung, Re-Authentifizierung', async () => {
    const page = netadmin;
    actions = captureActions(page);
    await page.goto(networkPath());
    await page.getByRole('link', { name: 'Netz bearbeiten' }).first().click();
    await expect(page).toHaveURL(/\/edit$/);

    await page.getByLabel('Beschreibung').fill('Kundennetz aus dem Kernablauf');
    await page.getByLabel('VLAN').selectOption({ label: '110 – Kunden Alpha' });
    await page.getByRole('button', { name: 'Gateway hinzufügen' }).click();
    await page.getByRole('button', { name: 'Gateway hinzufügen' }).click();
    const gateways = page.getByRole('listitem').filter({ has: page.getByLabel('Adresse') });
    await expect(gateways).toHaveCount(2);
    await gateways.nth(0).getByLabel('Adresse').fill('10.30.0.1');
    await gateways.nth(0).getByLabel('Rolle').selectOption({ label: 'Primary' });
    await gateways.nth(0).getByLabel('Standardroute').check();
    await gateways.nth(1).getByLabel('Adresse').fill('10.30.0.254');
    await gateways.nth(1).getByLabel('Rolle').selectOption({ label: 'VRRP-VIP' });
    await gateways.nth(1).getByLabel('Gruppe').fill('10');
    await gateways.nth(1).getByLabel('Priorität').fill('100');
    await page.getByRole('button', { name: 'Weiter zur Prüfung' }).click();

    // Differenzansicht: beide Gateways sind neu; gespeichert wird erst mit Begründung.
    const review = page.getByRole('region', { name: 'Gateways' });
    await expect(review.getByRole('listitem')).toHaveCount(2);
    await expect(review).toContainText('10.30.0.1');
    await expect(review).toContainText('10.30.0.254');
    const save = page.getByRole('button', { name: 'Änderungen speichern' });
    await expect(save).toBeDisabled();
    await page.getByLabel('Begründung').fill('kurz');
    await expect(save).toBeDisabled();
    await page.getByLabel('Begründung').fill(REASON);
    await expect(save).toBeEnabled();

    // Die Anmeldung liegt länger als 15 Minuten zurück ⇒ Gateway-Änderung verlangt Re-Auth.
    await ageReauth(USERS.netadmin.email, 20);
    await save.click();
    const reauth = page.getByRole('dialog', { name: 'Anmeldung bestätigen' });
    await expect(reauth).toBeVisible();
    await reauth.getByLabel('Passwort', { exact: true }).fill('falsches-passwort-123');
    await reauth.getByRole('button', { name: 'Bestätigen' }).click();
    await expect(reauth.getByRole('alert')).toBeVisible();
    await expect(page).toHaveURL(/\/edit$/);
    await reauth.getByLabel('Passwort', { exact: true }).fill(PASSWORD);
    await reauth.getByRole('button', { name: 'Bestätigen' }).click();

    // Nach der Bestätigung wird der Vorgang fortgesetzt und gespeichert.
    await expect(page).toHaveURL(new RegExp(`${networkPath()}$`));
    const saved = page.getByRole('region', { name: 'Gateways' });
    await expect(saved.getByRole('listitem')).toHaveCount(2);
    await expect(saved.getByRole('listitem').nth(0)).toContainText('10.30.0.1');
    await expect(saved.getByRole('listitem').nth(0)).toContainText('Primary');
    await expect(saved.getByRole('listitem').nth(0)).toContainText('Standardroute');
    await expect(saved.getByRole('listitem').nth(1)).toContainText('10.30.0.254');
    await expect(saved.getByRole('listitem').nth(1)).toContainText('VRRP-VIP');
    await expect(saved.getByRole('listitem').nth(1)).toContainText('Gruppe 10');
    await expect(page.getByRole('main')).toContainText('110');

    // Die Begründung steht im Verlauf des Netzes (Audit-Log, derselbe Vorgang).
    const history = await apiCall(page, 'GET', `/api/v1/networks/${networkId}/history`);
    expect(history.status()).toBe(200);
    expect(await history.text()).toContain(REASON);
    // Mitgeschnitten für die Replay-Tests: Vorschau und Speichern von „Netz bearbeiten“ (die
    // Re-Authentifizierung ist eine eigene Action des jeweiligen Kontos und bleibt außen vor).
    actions = actions.filter((action) => action.body.includes('"settings"'));
    expect(actions.length).toBeGreaterThanOrEqual(2);
    expect(actions.some((action) => action.body.includes(REASON))).toBe(true);
  });

  test('vergibt und bearbeitet Adressen', async () => {
    const page = netadmin;
    await page.goto(networkPath());

    await page.getByRole('button', { name: 'Adresse anlegen' }).click();
    const create = page.getByRole('dialog', { name: 'Adresse anlegen' });
    await create.getByLabel('IP-Adresse').fill('10.30.0.10');
    await create.getByLabel('Hostname').fill('app01.kern.example.test');
    await create.getByRole('button', { name: 'Anlegen' }).click();
    await expect(create).toBeHidden();
    await expect(addressRow(page, '10.30.0.10')).toContainText('app01.kern.example.test');

    // Nächste freie IP: überspringt das Gateway .1.
    await page.getByRole('button', { name: 'Nächste freie IP' }).click();
    const next = page.getByRole('dialog', { name: 'Nächste freie IP' });
    await expect(next).toContainText('10.30.0.2');
    await next.getByLabel('Hostname').fill('app02.kern.example.test');
    await next.getByRole('button', { name: 'Adresse belegen' }).click();
    await expect(next).toBeHidden();
    await expect(addressRow(page, '10.30.0.2')).toContainText('app02.kern.example.test');

    // Bearbeiten über „Details und Verlauf“.
    await page.getByRole('button', { name: 'Aktionen für 10.30.0.10' }).click();
    await page.getByRole('menuitem', { name: 'Details und Verlauf' }).click();
    const details = page.getByRole('dialog', { name: '10.30.0.10' });
    await details.getByLabel('Beschreibung').fill('Applikationsserver');
    await details.getByLabel('Status').selectOption({ label: 'Reserviert' });
    await details.getByRole('button', { name: 'Speichern' }).click();
    await expect(details).toBeHidden();
    await expect(addressRow(page, '10.30.0.10')).toContainText('Applikationsserver');
    await expect(addressRow(page, '10.30.0.10')).toContainText('Reserviert');
  });

  test('Gateway-Zeilen sind in der Adresspflege nicht änderbar', async () => {
    const page = netadmin;
    await page.goto(networkPath());
    for (const ip of ['10.30.0.1', '10.30.0.254']) {
      const row = gatewayRow(page, ip);
      await expect(row).toHaveCount(1);
      await expect(
        row.getByRole('img', { name: 'Gateway – nur über „Netz bearbeiten“ änderbar' }),
      ).toBeVisible();
      // Keine Auswahl, kein Aktionsmenü, keine Eingabefelder.
      await expect(row.getByRole('checkbox')).toHaveCount(0);
      await expect(row.getByRole('button')).toHaveCount(0);
      await expect(row.getByRole('textbox')).toHaveCount(0);
    }
    await expect(
      page.getByRole('button', { name: 'Aktionen für 10.30.0.1', exact: true }),
    ).toHaveCount(0);

    // Auch an der Oberfläche vorbei: die API antwortet 409 gateway_protected.
    const network = await (await apiCall(page, 'GET', `/api/v1/networks/${networkId}`)).json();
    const gateway = (network as { gateways: { addressId: number }[] }).gateways[0]!;
    const current = (await (
      await apiCall(page, 'GET', `/api/v1/addresses/${gateway.addressId}`)
    ).json()) as { version: number; status: string };
    expect(current.status).toBe('gateway');
    const patch = await apiCall(page, 'PATCH', `/api/v1/addresses/${gateway.addressId}`, {
      version: current.version,
      hostname: 'gw-umbenannt.example.test',
    });
    expect(patch.status()).toBe(409);
    expect(await patch.json()).toMatchObject({ code: 'gateway_protected' });
    const release = await apiCall(page, 'DELETE', `/api/v1/addresses/${gateway.addressId}`, {
      version: current.version,
    });
    expect(release.status()).toBe(409);
    // Als neue Adresse lässt sich die Gateway-IP nicht anlegen.
    await page.getByRole('button', { name: 'Adresse anlegen' }).click();
    const create = page.getByRole('dialog', { name: 'Adresse anlegen' });
    await create.getByLabel('IP-Adresse').fill('10.30.0.1');
    await create.getByRole('button', { name: 'Anlegen' }).click();
    // Die Ablehnung steht im Dialog am Adressfeld; der Dialog bleibt offen, nichts wurde angelegt.
    await expect(create.getByRole('alert')).toContainText(
      'Gateway-Adressen lassen sich nur über „Netz bearbeiten“ ändern',
    );
    await expect(create.getByLabel('IP-Adresse')).toHaveAttribute('aria-invalid', 'true');
    await expect(create).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(gatewayRow(page, '10.30.0.1')).toHaveCount(1);
  });
});

test.describe('Operator', () => {
  test('weist das Netz einem Kunden zu', async () => {
    const page = operator;
    await page.goto(`/customers/${world().customers.alpha}`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Alpha GmbH');
    await page.getByRole('button', { name: 'Netz zuweisen' }).click();
    const dialog = page.getByRole('dialog', { name: 'Netz zuweisen' });
    await dialog.getByLabel('Netz (CIDR)').fill(NETWORK);
    await dialog.getByLabel('Notiz').fill('Auftrag 2026-123');
    await dialog.getByRole('button', { name: 'Kunden zuweisen' }).click();
    await expect(dialog).toBeHidden();
    const table = page.getByRole('table', { name: 'Netze' });
    await expect(table.getByRole('link', { name: NETWORK, exact: true })).toBeVisible();

    await page.goto(networkPath());
    await expect(page.getByRole('main')).toContainText('Alpha GmbH');
  });

  test('pflegt Adressen, legt aber keine Netze an und ändert keine Gateways', async () => {
    const page = operator;

    // Adresspflege ist erlaubt.
    await page.goto(networkPath());
    await page.getByRole('button', { name: 'Adresse anlegen' }).click();
    const create = page.getByRole('dialog', { name: 'Adresse anlegen' });
    await create.getByLabel('IP-Adresse').fill('10.30.0.30');
    await create.getByLabel('Hostname').fill('op.kern.example.test');
    await create.getByRole('button', { name: 'Anlegen' }).click();
    await expect(create).toBeHidden();
    await expect(addressRow(page, '10.30.0.30')).toContainText('op.kern.example.test');

    // Kein Weg zu „Netz bearbeiten“ – weder als Link noch per URL.
    await expect(page.getByRole('link', { name: 'Netz bearbeiten' })).toHaveCount(0);
    await page.goto(`${networkPath()}/edit`);
    await expect(page.getByRole('main').getByRole('alert')).toContainText(
      'Sie dürfen dieses Netz nicht bearbeiten',
    );
    await expect(page.getByRole('button', { name: 'Weiter zur Prüfung' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Gateway hinzufügen' })).toHaveCount(0);

    // Keine Netze und Container anlegen.
    await page.goto('/prefixes');
    await expect(page.getByRole('button', { name: 'Container anlegen' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Netz anlegen' })).toHaveCount(0);
    await page.goto('/networks/new');
    await expect(page.getByRole('main').getByRole('alert')).toContainText(
      'Sie dürfen keine Netze anlegen',
    );
    await page.goto(`/prefixes/${world().container}`);
    await expect(page.getByRole('button', { name: 'Aufteilen' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'In den Papierkorb' })).toHaveCount(0);

    // An der Oberfläche vorbei: REST-API.
    const settings = await apiCall(page, 'PUT', `/api/v1/networks/${networkId}/settings`, {
      version: 1,
      reason: 'Operator ändert das Gateway',
      settings: { gateways: [{ address: '10.30.0.99', role: 'primary' }] },
    });
    expect(settings.status()).toBe(403);
    for (const [path, body] of [
      ['/api/v1/prefixes', { cidr: '10.31.0.0/16' }],
      ['/api/v1/networks', { cidr: '10.30.1.0/24', settings: {} }],
      [`/api/v1/prefixes/${world().container}/allocate`, { prefixLen: 24 }],
      [`/api/v1/prefixes/${networkId}/split`, { prefixLen: 25 }],
    ] as const) {
      const response = await apiCall(page, 'POST', path, body);
      expect(response.status(), path).toBe(403);
    }
    const removed = await apiCall(page, 'DELETE', `/api/v1/prefixes/${networkId}`, {});
    expect(removed.status()).toBe(403);
  });

  test('Server Actions von „Netz bearbeiten“ mit der Operator-Session abgespielt: abgelehnt', async () => {
    expect(actions.length).toBeGreaterThanOrEqual(2);
    for (const action of actions) {
      const result = await replayAction(operator, action);
      expect(result.text, action.url).toContain('"code":"forbidden"');
      expect(result.text).not.toContain('"ok":true');
    }
  });
});

for (const [label, getPage] of [
  ['Kunde-Admin', () => kundeAdmin],
  ['Kunde-Benutzer', () => kundeBenutzer],
] as const) {
  test.describe(label, () => {
    test('sieht im Portal nur die eigenen Netze', async () => {
      const page = getPage();
      await page.goto('/portal/networks');
      const table = page.getByRole('table');
      await expect(table.getByRole('link', { name: NETWORK, exact: true })).toBeVisible();
      await expect(table.getByRole('link', { name: '10.20.1.0/24', exact: true })).toBeVisible();
      // Netz von Beta, internes Netz und Container erscheinen nicht.
      await expect(page.getByRole('main')).not.toContainText('10.20.2.0/24');
      await expect(page.getByRole('main')).not.toContainText('10.20.3.0/24');
      await expect(page.getByRole('main')).not.toContainText('Beta');
      await expect(page.getByRole('main')).not.toContainText(CONTAINER);
      await expect(table.getByRole('row')).toHaveCount(3);

      // Fremde Netze sind auch per URL und API nicht erreichbar: HTTP 404 mit der
      // „Nicht gefunden“-Seite – nicht von einer unbekannten ID zu unterscheiden.
      for (const id of [world().networks.beta, world().networks.internal, 999_999]) {
        const foreign = await page.goto(`/portal/networks/${id}`);
        expect(foreign!.status(), `/portal/networks/${id}`).toBe(404);
        await expect(page.getByRole('heading', { name: NOT_FOUND_HEADING })).toBeVisible();
        await expect(page.locator('body')).not.toContainText('10.20.2.');
        await expect(page.locator('body')).not.toContainText('10.20.3.');
        expect(await foreign!.text()).not.toMatch(/Beta|10\.20\.[23]\./);
      }
      for (const id of [world().networks.beta, world().networks.internal, world().container]) {
        expect((await apiCall(page, 'GET', `/api/v1/networks/${id}`)).status()).toBe(404);
        expect((await apiCall(page, 'GET', `/api/v1/prefixes/${id}`)).status()).toBe(404);
      }
      const list = await apiCall(page, 'GET', '/api/v1/prefixes');
      const text = await list.text();
      expect(text).toContain(NETWORK);
      expect(text).not.toContain('10.20.2.0/24');
      expect(text).not.toContain('Beta');
      expect(text).not.toContain('intern');
    });

    test('Netzeinstellungen sind nur lesbar, Adressen pflegbar', async () => {
      const page = getPage();
      const suffix = label === 'Kunde-Admin' ? '40' : '41';
      const ip = `10.30.0.${suffix}`;
      await page.goto(`/portal/networks/${networkId}`);
      await expect(page.getByRole('heading', { name: 'Adressen pflegen', level: 1 })).toBeVisible();
      await expect(page.getByRole('img', { name: 'Nur lesbar' })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Netz bearbeiten' })).toHaveCount(0);
      const gateways = page.getByRole('region', { name: 'Gateways' });
      await expect(gateways).toContainText('10.30.0.1');
      await expect(gateways).toContainText('10.30.0.254');
      // Interne Felder der Betreiber fehlen.
      await expect(page.getByRole('main')).not.toContainText('Interne Notiz');
      await expect(page.getByRole('columnheader', { name: 'Kunde' })).toHaveCount(0);

      // Adresse anlegen – nur Kundenfelder, kein DHCP, keine Sperre.
      await page.getByRole('button', { name: 'Adresse anlegen' }).click();
      const create = page.getByRole('dialog', { name: 'Adresse anlegen' });
      await expect(create.getByLabel('Interne Notiz')).toHaveCount(0);
      await expect(create.getByLabel('Für Kunden sperren')).toHaveCount(0);
      await expect(create.getByLabel('Status').getByRole('option')).toHaveText([
        'Vergeben',
        'Reserviert',
      ]);
      await create.getByLabel('IP-Adresse').fill(ip);
      await create.getByLabel('Hostname').fill(`kunde${suffix}.kern.example.test`);
      await create.getByRole('button', { name: 'Anlegen' }).click();
      await expect(create).toBeHidden();
      await expect(addressRow(page, ip)).toContainText(`kunde${suffix}.kern.example.test`);

      // Hostname/Beschreibung direkt in der Zeile ändern.
      await page.getByRole('button', { name: `Aktionen für ${ip}` }).click();
      await page.getByRole('menuitem', { name: 'Hostname/Beschreibung bearbeiten' }).click();
      const row = addressRow(page, ip);
      await row.getByRole('textbox', { name: 'Beschreibung' }).fill('vom Kunden gepflegt');
      await row.getByRole('button', { name: 'Speichern' }).click();
      await expect(row.getByRole('textbox')).toHaveCount(0);
      await expect(row).toContainText('vom Kunden gepflegt');

      // Gateway-Zeilen: sichtbar, aber ohne Auswahl und Aktionen.
      const gateway = gatewayRow(page, '10.30.0.1');
      await expect(gateway).toHaveCount(1);
      await expect(gateway.getByRole('checkbox')).toHaveCount(0);
      await expect(gateway.getByRole('button')).toHaveCount(0);
    });

    test('kann das Netz nicht bearbeiten – weder per URL noch per API noch per Server Action', async () => {
      const page = getPage();
      // Direkte URLs der Betreiber-Oberfläche führen ins Portal zurück.
      for (const path of [`${networkPath()}/edit`, networkPath(), '/networks/new', '/prefixes']) {
        await page.goto(path);
        await expect(page, path).toHaveURL(/\/portal$/);
      }

      const before = await (await apiCall(netadmin, 'GET', `/api/v1/networks/${networkId}`)).text();

      // REST-API: Einstellungen, Vorschau, Gateways über die Adresspflege.
      const body = {
        version: 1,
        name: 'Vom Kunden umbenannt',
        reason: 'Kunde ändert sein Gateway selbst',
        settings: { gateways: [{ address: '10.30.0.99', role: 'primary', isDefaultRoute: true }] },
      };
      for (const [method, path] of [
        ['PUT', `/api/v1/networks/${networkId}/settings`],
        ['POST', `/api/v1/networks/${networkId}/settings/preview`],
      ] as const) {
        const response = await apiCall(page, method, path, body);
        expect(response.status(), path).toBe(403);
        expect(await response.json()).toMatchObject({ code: 'forbidden' });
      }
      const own = (await (await apiCall(page, 'GET', `/api/v1/networks/${networkId}`)).json()) as {
        gateways: { addressId: number }[];
        capabilities: { canEditNetwork: boolean; canEditGateways: boolean };
      };
      expect(own.capabilities.canEditNetwork).toBe(false);
      expect(own.capabilities.canEditGateways).toBe(false);
      const gateway = await apiCall(
        page,
        'PATCH',
        `/api/v1/addresses/${own.gateways[0]!.addressId}`,
        {
          version: 1,
          hostname: 'gw.kunde.example.test',
        },
      );
      expect(gateway.status()).toBe(409);
      expect(await gateway.json()).toMatchObject({ code: 'gateway_protected' });

      // Server Actions: die Requests des Netzadmins, abgespielt mit der Kunden-Session.
      expect(actions.length).toBeGreaterThanOrEqual(2);
      for (const action of actions) {
        const result = await replayAction(page, action);
        expect(result.text, action.url).toContain('"code":"forbidden"');
        expect(result.text).not.toContain('"ok":true');
      }
      // … und gegen die Portal-Seite geschickt (andere Route, dieselbe Action-ID).
      for (const action of actions) {
        const result = await replayAction(page, {
          ...action,
          url: action.url.replace(/\/networks\/\d+(\/edit)?$/, `/portal/networks/${networkId}`),
        });
        expect(result.text).not.toContain('"ok":true');
      }

      const after = await (await apiCall(netadmin, 'GET', `/api/v1/networks/${networkId}`)).text();
      expect(after).toBe(before);
    });
  });
}

test.describe('Kunde-Admin und Kunde-Benutzer im Vergleich', () => {
  test('nur der Kunde-Admin verwaltet Benutzer', async () => {
    await kundeAdmin.goto('/portal/users');
    await expect(kundeAdmin.getByRole('heading', { name: 'Benutzer', level: 1 })).toBeVisible();
    await expect(kundeAdmin.getByRole('table', { name: 'Benutzer' })).toContainText('Anton Alpha');
    // Benutzer anderer Kunden und Betreiber erscheinen nicht.
    await expect(kundeAdmin.getByRole('main')).not.toContainText('Berta Beta');
    await expect(kundeAdmin.getByRole('main')).not.toContainText('Netzadmin');

    await kundeBenutzer.goto('/portal/users');
    await expect(kundeBenutzer.getByRole('table', { name: 'Benutzer' })).toHaveCount(0);
    const users = await apiCall(
      kundeBenutzer,
      'GET',
      `/api/v1/customers/${world().customers.alpha}/users`,
    );
    expect(users.status()).toBe(403);
  });
});

test.describe('Leser (Betreiber)', () => {
  test('sieht Netz und Adressen, kann aber nichts ändern', async () => {
    const page = leser;
    await page.goto(networkPath());
    await expect(page.getByRole('region', { name: 'Gateways' })).toContainText('10.30.0.254');
    await expect(addressRow(page, '10.30.0.10')).toContainText('app01.kern.example.test');
    await expect(page.getByRole('link', { name: 'Netz bearbeiten' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Adresse anlegen' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Nächste freie IP' })).toHaveCount(0);
    await expect(page.getByRole('checkbox')).toHaveCount(0);
    // Das Zeilenmenü bietet nur die Ansicht – kein Bearbeiten, kein Freigeben.
    await page.getByRole('button', { name: 'Aktionen für 10.30.0.10' }).click();
    await expect(page.getByRole('menuitem')).toHaveText(['Details und Verlauf']);
    await page.getByRole('menuitem', { name: 'Details und Verlauf' }).click();
    const details = page.getByRole('dialog', { name: '10.30.0.10' });
    await expect(details).toBeVisible();
    await expect(details.getByRole('button', { name: 'Speichern' })).toHaveCount(0);
    await page.keyboard.press('Escape');

    await page.goto(`${networkPath()}/edit`);
    await expect(page.getByRole('main').getByRole('alert')).toContainText(
      'Sie dürfen dieses Netz nicht bearbeiten',
    );
    await page.goto(`/customers/${world().customers.alpha}`);
    await expect(page.getByRole('button', { name: 'Netz zuweisen' })).toHaveCount(0);

    for (const [method, path, body] of [
      ['POST', `/api/v1/networks/${networkId}/addresses`, { address: '10.30.0.77' }],
      ['PUT', `/api/v1/prefixes/${networkId}/assignment`, { customerId: world().customers.beta }],
      ['PUT', `/api/v1/networks/${networkId}/settings`, { version: 1, reason: 'Leser ändert' }],
      ['POST', '/api/v1/prefixes', { cidr: '10.32.0.0/16' }],
    ] as const) {
      const response = await apiCall(page, method, path, body);
      expect(response.status(), path).toBe(403);
    }
    for (const action of actions) {
      const result = await replayAction(page, action);
      expect(result.text).toContain('"code":"forbidden"');
    }
  });
});
