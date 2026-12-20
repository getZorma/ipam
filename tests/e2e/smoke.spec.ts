import { expect, test } from '@playwright/test';
import { storageStatePath } from './support/env';

// Rauchtests des App-Gerüsts: Route-Groups, Zielgruppentrennung, Navigation je Rolle.
test.describe('ohne Anmeldung', () => {
  test('geschützte Seiten leiten zur Anmeldung', async ({ page }) => {
    for (const path of ['/prefixes', '/portal', '/admin/users', '/account/security']) {
      await page.goto(path);
      await expect(page).toHaveURL(/\/login$/);
    }
    await expect(page.getByRole('heading', { name: 'Anmelden' })).toBeVisible();
  });

  test('die API antwortet mit problem+json', async ({ request }) => {
    const anonymous = await request.get('/api/v1/prefixes');
    expect(anonymous.status()).toBe(401);
    expect(anonymous.headers()['content-type']).toContain('application/problem+json');
    expect(await anonymous.json()).toMatchObject({ code: 'unauthenticated', status: 401 });
  });

  test('die Dev-Attrappe ist abgeschaltet', async ({ page, request }) => {
    const response = await request.get('/api/dev/login?as=superadmin', { maxRedirects: 0 });
    expect(response.status()).toBe(404);
    await page.goto('/prefixes');
    await expect(page).toHaveURL(/\/login$/);
  });
});

test.describe('Superadmin', () => {
  test.use({ storageState: storageStatePath('superadmin') });

  test('sieht die Betreiber-Oberfläche mit Administration', async ({ page }) => {
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Hauptnavigation' });
    await expect(nav.getByRole('link', { name: 'Prefixe' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Updates und Backups' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Benutzer und Rollen' })).toBeVisible();
    await nav.getByRole('link', { name: 'Prefixe' }).click();
    await expect(page.getByRole('heading', { name: 'Prefixe', level: 1 })).toBeVisible();
    await expect(page.getByRole('main')).toContainText('10.20.0.0/16');
  });
});

test.describe('Operator', () => {
  test.use({ storageState: storageStatePath('operator') });

  test('sieht keine Administration', async ({ page }) => {
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Hauptnavigation' });
    await expect(nav.getByRole('link', { name: 'Kunden' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Updates und Backups' })).toHaveCount(0);
    await expect(nav.getByRole('link', { name: 'Benutzer und Rollen' })).toHaveCount(0);
    await expect(nav.getByRole('link', { name: 'Einstellungen' })).toHaveCount(0);
  });
});

test.describe('Kunde-Benutzer', () => {
  test.use({ storageState: storageStatePath('kundeBenutzer') });

  test('landet im Portal und kommt nicht in die Betreiber-Oberfläche', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/portal$/);
    const nav = page.getByRole('navigation', { name: 'Hauptnavigation' });
    await expect(nav.getByRole('link', { name: 'Meine Netze' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Benutzer' })).toHaveCount(0);
    for (const path of ['/prefixes', '/customers', '/admin/users', '/audit', '/vpn']) {
      await page.goto(path);
      await expect(page).toHaveURL(/\/portal$/);
    }
    const forbidden = await page.request.get('/api/v1/sites');
    expect(forbidden.status()).toBe(403);
    expect(await forbidden.json()).toMatchObject({ code: 'forbidden', status: 403 });
  });
});
