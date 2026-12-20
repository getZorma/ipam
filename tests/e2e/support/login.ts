/**
 * Anmeldung in den E2E-Tests: immer über das echte Login-Formular mit Passwort (AP-17) – die
 * Dev-Attrappe ist auf dem Testserver abgeschaltet.
 *
 * Die meisten Tests starten mit einer gespeicherten Session ihrer Rolle
 * (`test.use({ storageState: storageStatePath('operator') })`, erzeugt in `auth.setup.ts`).
 * `loginAs()` meldet in einem frischen Kontext an – für Abläufe rund um Login und Session.
 */
import { type Browser, type BrowserContext, type Page, expect } from '@playwright/test';
import { PASSWORD, type RoleKey, type TestUser, USERS, storageStatePath } from './env';

const isCustomer = (user: TestUser) => user.role.startsWith('customer_');

/** Startseite je Zielgruppe: Betreiber `/`, Kunden `/portal`. */
export const homeOf = (user: TestUser): RegExp => (isCustomer(user) ? /\/portal$/ : /:\d+\/$/);

export async function fillLogin(page: Page, email: string, password: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('E-Mail-Adresse').fill(email);
  await page.getByLabel('Passwort', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
}

/** Meldet `user` an und wartet auf die Startseite seiner Zielgruppe. */
export async function loginAs(
  page: Page,
  user: TestUser | RoleKey,
  password = PASSWORD,
): Promise<void> {
  const account = typeof user === 'string' ? USERS[user] : user;
  await fillLogin(page, account.email, password);
  await expect(page).toHaveURL(homeOf(account));
}

export async function logout(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Benutzermenü' }).click();
  await page.getByRole('menuitem', { name: 'Abmelden' }).click();
  await expect(page).toHaveURL(/\/login/);
}

/** Neuer Browser-Kontext mit der gespeicherten Session einer Rolle. */
export async function contextFor(browser: Browser, role: RoleKey): Promise<BrowserContext> {
  return browser.newContext({
    storageState: storageStatePath(role),
    locale: 'de-DE',
    timezoneId: 'Europe/Berlin',
  });
}

export async function pageFor(browser: Browser, role: RoleKey): Promise<Page> {
  return (await contextFor(browser, role)).newPage();
}
