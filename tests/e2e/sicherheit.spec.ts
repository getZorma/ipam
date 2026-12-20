/**
 * Sicherheit auf HTTP-Ebene (AP-17, Plan B §4.1) – gegen den laufenden Server, also inklusive
 * Proxy (`src/proxy.ts`), Next.js und Browser:
 *
 *   Security-Header und CSP mit Nonce auf ALLEN Seiten jeder Zielgruppe – dabei wird jede Seite
 *   einmal gegen echte Daten gerendert (ohne Dev-Attrappe, ohne UI-Mocks)
 *   API-Antworten: restriktive CSP, kein Caching
 *   CSRF: Request ohne bzw. mit fremdem Origin, echtes Cross-Site-Formular im Browser
 *   Server Action mit fremder Herkunft
 *
 * Die fachliche Sicherheits-Suite (Mandantentrennung, Gateway-Schutz, Tokens …) liegt unter
 * tests/security und läuft mit `pnpm test:security`.
 */
import { type Page, type Response, expect, test } from '@playwright/test';
import { BASE_URL, SERVER_MODE, type RoleKey, storageStatePath } from './support/env';
import { apiCall, captureActions, replayAction } from './support/http';
import { loadWorld } from './support/seed';

const FOREIGN_ORIGIN = 'http://angreifer.example';

function cspOf(response: Response): Record<string, string> {
  const header = response.headers()['content-security-policy'] ?? '';
  return Object.fromEntries(
    header
      .split(';')
      .map((directive) => directive.trim())
      .filter(Boolean)
      .map((directive) => {
        const [name, ...values] = directive.split(/\s+/);
        return [name!, values.join(' ')];
      }),
  );
}

/** Prüft die Header einer HTML-Antwort und liefert den Nonce. */
function expectPageHeaders(response: Response, path: string): string {
  const headers = response.headers();
  expect(headers['x-content-type-options'], path).toBe('nosniff');
  expect(headers['x-frame-options'], path).toBe('DENY');
  expect(headers['referrer-policy'], path).toBe('same-origin');
  expect(headers['permissions-policy'], path).toContain('camera=()');
  expect(headers['cross-origin-opener-policy'], path).toBe('same-origin');
  expect(headers['cross-origin-resource-policy'], path).toBe('same-origin');
  expect(headers['x-powered-by'], path).toBeUndefined();
  expect(headers['server'], path).toBeUndefined();
  expect(headers['access-control-allow-origin'], path).toBeUndefined();
  expect(headers['x-request-id'], path).toMatch(/^[A-Za-z0-9._-]{8,64}$/);
  // Seiten mit Mandantendaten landen in keinem gemeinsamen Cache.
  expect(headers['cache-control'] ?? '', path).toMatch(/no-store|private/);

  const csp = cspOf(response);
  expect(csp['default-src'], path).toBe("'self'");
  expect(csp['frame-ancestors'], path).toBe("'none'");
  expect(csp['object-src'], path).toBe("'none'");
  expect(csp['frame-src'], path).toBe("'none'");
  expect(csp['base-uri'], path).toBe("'self'");
  expect(csp['form-action'], path).toBe("'self'");
  const script = csp['script-src'] ?? '';
  const nonce = /'nonce-([A-Za-z0-9+/=_-]{16,})'/.exec(script)?.[1];
  expect(nonce, `${path}: script-src = ${script}`).toBeTruthy();
  expect(script, path).toContain("'strict-dynamic'");
  expect(script, path).not.toContain("'unsafe-inline'");
  expect(script, path).not.toMatch(/\*|https?:|data:/);
  // Nur `next dev` braucht eval (Fehler-Stacks); der Produktions-Build nicht.
  if (SERVER_MODE === 'start') {
    expect(script, path).not.toContain("'unsafe-eval'");
    expect(csp['connect-src'], path).toBe("'self'");
  }
  return nonce!;
}

/**
 * Jedes `<script>` im ausgelieferten HTML trägt den Nonce der Antwort – sonst führt der Browser
 * es nicht aus. (Skripte, die ein Skript mit Nonce nachlädt, deckt `'strict-dynamic'` ab.)
 */
function expectScriptsNonced(html: string, nonce: string, path: string): void {
  const tags = html.match(/<script\b[^>]*>/g) ?? [];
  expect(tags.length, `${path}: keine Skripte im HTML`).toBeGreaterThan(0);
  for (const tag of tags) {
    if (/type="application\/(ld\+)?json"/.test(tag)) continue;
    expect(tag, `${path}: Skript ohne Nonce`).toContain(`nonce="${nonce}"`);
  }
  // Keine Inline-Handler, die eine CSP mit 'unsafe-inline' bräuchten.
  expect(html, path).not.toMatch(/<[a-z][^>]*\son(click|load|error|submit|mouseover)=/i);
  expect(html, path).not.toMatch(/href="javascript:/i);
}

function watchCspViolations(page: Page): string[] {
  const violations: string[] = [];
  page.on('console', (message) => {
    const text = message.text();
    if (/Content Security Policy|Refused to (load|execute|apply|connect|frame)/i.test(text)) {
      violations.push(text.slice(0, 300));
    }
  });
  return violations;
}

async function checkPages(page: Page, paths: string[]): Promise<void> {
  const violations = watchCspViolations(page);
  const nonces = new Set<string>();
  for (const path of paths) {
    const response = await page.goto(path);
    expect(response, path).not.toBeNull();
    expect(response!.status(), `${path} → ${response!.status()}`).toBeLessThan(400);
    expect(new URL(page.url()).pathname, `${path} wurde umgeleitet`).toBe(path.split('?')[0]);
    const nonce = expectPageHeaders(response!, path);
    await expect(page.locator('h1').first(), path).toBeVisible();
    expectScriptsNonced(await response!.text(), nonce, path);
    // Die Seite zeigt weder die Fehlerseite noch Mock-Daten.
    await expect(page.locator('body'), path).not.toContainText('Anzeige mit Mock-Daten');
    await expect(page.locator('body'), path).not.toContainText('not implemented');
    await expect(page.locator('body'), path).not.toContainText('Etwas ist schiefgelaufen');
    nonces.add(nonce);
  }
  // Je Antwort ein neuer Nonce.
  expect(nonces.size).toBe(paths.length);
  expect(violations, 'CSP-Verstöße im Browser').toEqual([]);
}

test.describe('Security-Header und CSP auf allen Seiten', () => {
  test('öffentliche Seiten (ohne Anmeldung)', async ({ page }) => {
    await checkPages(page, [
      '/login',
      '/forgot-password',
      '/reset-password/kein-gueltiges-token-0123456789abcdef',
      '/invite/kein-gueltiges-token-0123456789abcdef',
    ]);
    // Auch die Weiterleitung zur Anmeldung und die 404-Seite tragen die Header.
    for (const path of ['/prefixes', '/portal', '/gibt-es-nicht']) {
      const response = await page.request.get(path, { maxRedirects: 0 });
      expect([302, 303, 307, 308, 404], path).toContain(response.status());
      const headers = response.headers();
      expect(headers['x-content-type-options'], path).toBe('nosniff');
      expect(headers['x-frame-options'], path).toBe('DENY');
      expect(headers['content-security-policy'], path).toContain("frame-ancestors 'none'");
      if (response.status() !== 404) expect(headers['location'], path).toMatch(/\/login$/);
    }
  });

  const staffPages = (): string[] => {
    const world = loadWorld();
    return [
      '/',
      '/prefixes',
      `/prefixes/${world.container}`,
      `/networks/${world.networks.alpha}`,
      `/networks/${world.networks.alpha}/edit`,
      '/networks/new',
      '/search?q=alpha',
      '/customers',
      `/customers/${world.customers.alpha}`,
      '/sites',
      `/sites/${world.sites.fra}`,
      `/sites/${world.sites.fra}/vpn`,
      '/vlans',
      '/vpn',
      '/vpn/pools',
      '/vpn/conflicts',
      '/vpn/tunnels/new',
      '/import',
      '/export',
      '/trash',
      '/audit',
      '/admin/users',
      `/admin/users/${world.users.operator}`,
      '/admin/auth',
      '/admin/settings',
      '/admin/system/updates',
      '/account/security',
    ];
  };

  test.describe('Betreiber', () => {
    test.use({ storageState: storageStatePath('superadmin') });

    test('alle Seiten der Betreiber-Oberfläche (Superadmin)', async ({ page }) => {
      test.setTimeout(300_000);
      await checkPages(page, staffPages());
    });
  });

  test.describe('Kundenportal', () => {
    test.use({ storageState: storageStatePath('kundeAdmin') });

    test('alle Seiten des Portals (Kunde-Admin)', async ({ page }) => {
      test.setTimeout(180_000);
      const world = loadWorld();
      await checkPages(page, [
        '/portal',
        '/portal/networks',
        `/portal/networks/${world.networks.alpha}`,
        '/portal/addresses',
        '/portal/history',
        '/portal/export',
        '/portal/users',
        '/account/security',
      ]);
    });
  });

  for (const role of ['netadmin', 'operator', 'readonly', 'kundeBenutzer'] as RoleKey[]) {
    test.describe(`Rolle ${role}`, () => {
      test.use({ storageState: storageStatePath(role) });

      test('Startseite und Kontoseite', async ({ page }) => {
        await checkPages(page, [role === 'kundeBenutzer' ? '/portal' : '/', '/account/security']);
      });
    });
  }
});

test.describe('API-Antworten', () => {
  test.use({ storageState: storageStatePath('operator') });

  test('restriktive CSP, nosniff, kein Caching – auch für Fehler und CSV', async ({ page }) => {
    for (const path of [
      '/api/v1/me',
      '/api/v1/prefixes',
      '/api/v1/addresses',
      '/api/v1/users', // 403 für Operator
      '/api/v1/prefixes/987654321', // 404
      '/api/v1/export/addresses.csv',
      '/api/health/live',
    ]) {
      const response = await apiCall(page, 'GET', path);
      const headers = response.headers();
      expect(headers['content-security-policy'], path).toBe(
        "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
      );
      expect(headers['x-content-type-options'], path).toBe('nosniff');
      expect(headers['x-frame-options'], path).toBe('DENY');
      expect(headers['cache-control'], path).toContain('no-store');
      expect(headers['access-control-allow-origin'], path).toBeUndefined();
      expect(headers['x-powered-by'], path).toBeUndefined();
      if (response.status() >= 400) {
        expect(headers['content-type'], path).toContain('application/problem+json');
        const problem = (await response.json()) as Record<string, unknown>;
        // Keine Interna in Fehlermeldungen.
        expect(JSON.stringify(problem), path).not.toMatch(
          /stack|node_modules|\.ts:|SELECT |mysql/i,
        );
      }
    }
    const csv = await apiCall(page, 'GET', '/api/v1/export/addresses.csv');
    expect(csv.headers()['content-type']).toContain('text/csv');
    expect(csv.headers()['content-disposition']).toMatch(/^attachment; filename="[\w.-]+\.csv"$/);
  });
});

test.describe('CSRF', () => {
  test.use({ storageState: storageStatePath('superadmin') });

  const siteExists = async (page: Page, code: string): Promise<boolean> => {
    const response = await apiCall(page, 'GET', `/api/v1/sites?q=${code}`);
    return (await response.text()).includes(`"${code}"`);
  };

  test('schreibender Request ohne bzw. mit fremdem Origin: 403 csrf_failed', async ({ page }) => {
    const attempts: [string, Record<string, string>][] = [
      ['ohne Origin', {}],
      ['fremder Origin', { origin: FOREIGN_ORIGIN }],
      ['Origin: null', { origin: 'null' }],
      ['anderer Port', { origin: 'http://localhost:1' }],
      ['Sec-Fetch-Site: cross-site', { origin: BASE_URL, 'sec-fetch-site': 'cross-site' }],
    ];
    for (const [label, headers] of attempts) {
      // Bewusst ohne den Origin-Zusatz von `apiCall()`.
      const response = await page.request.post('/api/v1/sites', {
        data: { code: 'CSRF1', name: `CSRF ${label}` },
        headers,
        failOnStatusCode: false,
      });
      expect(response.status(), label).toBe(403);
      expect(await response.json(), label).toMatchObject({ code: 'csrf_failed' });
    }
    expect(await siteExists(page, 'CSRF1')).toBe(false);

    // Kontrolle: von der eigenen Herkunft gelingt derselbe Request.
    const own = await apiCall(page, 'POST', '/api/v1/sites', {
      code: 'CSRF0',
      name: 'eigene Herkunft',
    });
    expect(own.status()).toBe(201);
  });

  test('Formular einer fremden Seite im selben Browser legt nichts an', async ({
    page,
    context,
  }) => {
    const target = `${BASE_URL}/api/v1/sites`;
    // Klassischer Angriff: verstecktes Formular, dessen Text-Body wie JSON aussieht.
    await context.route(`${FOREIGN_ORIGIN}/**`, (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><title>Gewinnspiel</title>
          <form id="f" method="post" action="${target}" enctype="text/plain">
            <input name='{"code":"CSRF2","name":"vom Angreifer","x":"' value='"}'>
          </form>
          <script>
            fetch(${JSON.stringify(target)}, {
              method: 'POST', credentials: 'include', mode: 'no-cors',
              headers: { 'content-type': 'text/plain' },
              body: JSON.stringify({ code: 'CSRF3', name: 'per fetch' }),
            }).catch(() => {}).finally(() => document.getElementById('f').submit());
          </script>`,
      }),
    );
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.url() === target &&
          r.request().method() === 'POST' &&
          r.request().isNavigationRequest(),
      ),
      page.goto(`${FOREIGN_ORIGIN}/gewinnspiel`).catch(() => null),
    ]);
    expect([401, 403]).toContain(response.status());
    await page.waitForURL(target);

    // Zurück in der Anwendung: die Session besteht noch, angelegt wurde nichts.
    await page.goto('/sites');
    await expect(page.getByRole('heading', { name: 'Standorte', level: 1 })).toBeVisible();
    expect(await siteExists(page, 'CSRF2')).toBe(false);
    expect(await siteExists(page, 'CSRF3')).toBe(false);
  });

  test('Server Action mit fremder Herkunft wird nicht ausgeführt', async ({ page }) => {
    const actions = captureActions(page);
    await page.goto('/sites');
    await page.getByRole('button', { name: 'Standort anlegen' }).click();
    const dialog = page.getByRole('dialog', { name: 'Standort anlegen' });
    await dialog.getByLabel('Code').fill('ACT1');
    await dialog.getByLabel('Name').fill('Per Server Action');
    await dialog.getByRole('button', { name: /anlegen|Speichern/ }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('table', { name: 'Standorte' })).toContainText('ACT1');

    const create = actions.find((action) => action.body.includes('ACT1'));
    expect(create, 'Server Action „Standort anlegen“ mitgeschnitten').toBeDefined();

    // Kontrolle: Derselbe Request mit anderem Code und eigener Herkunft legt an.
    const control = await replayAction(page, create!, create!.body.replaceAll('ACT1', 'ACT2'));
    expect(control.text).toContain('"ok":true');
    expect(await siteExists(page, 'ACT2')).toBe(true);

    // Fremde Herkunft bzw. Cross-Site: nichts wird angelegt.
    const forged: [string, Record<string, string>][] = [
      ['ACT3', { origin: FOREIGN_ORIGIN }],
      ['ACT4', { origin: 'null' }],
      ['ACT5', { origin: BASE_URL, 'sec-fetch-site': 'cross-site' }],
    ];
    for (const [code, headers] of forged) {
      const response = await page.request.post(create!.url, {
        data: create!.body.replaceAll('ACT1', code),
        headers: {
          'next-action': create!.actionId,
          'content-type': create!.contentType,
          accept: 'text/x-component',
          ...headers,
        },
        failOnStatusCode: false,
      });
      expect(await response.text(), code).not.toContain('"ok":true');
      expect(await siteExists(page, code), code).toBe(false);
    }

    // Eine erfundene Action-ID führt nichts aus.
    const unknown = await page.request.post(create!.url, {
      data: create!.body.replaceAll('ACT1', 'ACT6'),
      headers: {
        'next-action': 'f'.repeat(create!.actionId.length),
        'content-type': create!.contentType,
        accept: 'text/x-component',
        origin: BASE_URL,
      },
      failOnStatusCode: false,
    });
    expect(await unknown.text()).not.toContain('"ok":true');
    expect(await siteExists(page, 'ACT6')).toBe(false);
  });
});
