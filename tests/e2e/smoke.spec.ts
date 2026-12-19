import { expect, test } from '@playwright/test';
import { loginAs } from './support/login';

// Rauchtests des App-Gerüsts aus AP-00: Route-Groups, Zielgruppentrennung, Navigation als Daten.
test.describe('App-Gerüst', () => {
  test('Unangemeldete landen auf der Login-Seite', async ({ page }) => {
    await page.goto('/prefixes');
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('heading', { name: 'Anmelden' })).toBeVisible();
  });

  test('Superadmin sieht die Betreiber-Oberfläche mit Administration', async ({ page }) => {
    await loginAs(page, 'superadmin');
    await expect(page).toHaveURL(/\/$/);
    const nav = page.getByRole('navigation', { name: 'Hauptnavigation' });
    await expect(nav.getByRole('link', { name: 'Prefixe' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Updates und Backups' })).toBeVisible();
    await nav.getByRole('link', { name: 'Prefixe' }).click();
    await expect(page.getByRole('heading', { name: 'Prefixe' })).toBeVisible();
  });

  test('Operator sieht keine Administration', async ({ page }) => {
    await loginAs(page, 'operator');
    const nav = page.getByRole('navigation', { name: 'Hauptnavigation' });
    await expect(nav.getByRole('link', { name: 'Kunden' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Updates und Backups' })).toHaveCount(0);
    await expect(nav.getByRole('link', { name: 'Benutzer und Rollen' })).toHaveCount(0);
  });

  test('Kundenbenutzer landen im Portal und kommen nicht in die Betreiber-Oberfläche', async ({
    page,
  }) => {
    await loginAs(page, 'customer_user@customer:1');
    await expect(page).toHaveURL(/\/portal$/);
    const nav = page.getByRole('navigation', { name: 'Hauptnavigation' });
    await expect(nav.getByRole('link', { name: 'Meine Netze' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Benutzer' })).toHaveCount(0);
    await page.goto('/prefixes');
    await expect(page).toHaveURL(/\/portal$/);
  });

  test('die API antwortet mit problem+json', async ({ page, request }) => {
    const anonymous = await request.get('/api/v1/prefixes');
    expect(anonymous.status()).toBe(401);
    expect(anonymous.headers()['content-type']).toContain('application/problem+json');

    await loginAs(page, 'customer_admin@customer:1');
    const forbidden = await page.request.get('/api/v1/sites');
    expect(forbidden.status()).toBe(403);
    expect(await forbidden.json()).toMatchObject({ code: 'forbidden', status: 403 });
  });
});
