/**
 * Anmeldung und Konto-Lebenszyklus (AP-17, Plan B §4.2) – jeder Test in einem frischen Browser
 * ohne gespeicherte Session:
 *
 *   Passwort-Login (Fehlversuch ohne Konten-Enumeration, Rücksprungziel, Abmelden)
 *   TOTP einrichten und mit zweitem Faktor anmelden
 *   Einladung per Mail (Mailpit) annehmen – Betreiber und Kundenbenutzer
 *   Passwort-Reset per Mail; danach sind alte Sessions und das alte Passwort ungültig
 *   Benutzer sperren beendet dessen Session
 */
import { type Browser, type Page, expect, test } from '@playwright/test';
import { EXTRA_USERS, PASSWORD, USERS } from './support/env';
import { apiCall } from './support/http';
import { fillLogin, loginAs, logout, pageFor } from './support/login';
import { linkPath, waitForMail } from './support/mailpit';
import { nextTotpCode, totpCode } from './support/totp';

const NEW_PASSWORD = 'Leuchtturm-Kaktus-Regen-58';
const LOGIN_FAILED = 'Anmeldung fehlgeschlagen';

async function freshPage(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ locale: 'de-DE', timezoneId: 'Europe/Berlin' });
  return context.newPage();
}

test.describe('Passwort-Login', () => {
  test('Fehlversuche sehen gleich aus – falsches Passwort wie unbekanntes Konto', async ({
    page,
  }) => {
    await fillLogin(page, USERS.readonly.email, 'ganz-falsches-passwort');
    const error = page.getByTestId('login-error');
    await expect(error).toContainText(LOGIN_FAILED);
    const wrongPassword = await error.textContent();
    await expect(page).toHaveURL(/\/login$/);

    await fillLogin(page, 'niemand@e2e.example.test', 'ganz-falsches-passwort');
    await expect(error).toContainText(LOGIN_FAILED);
    expect(await error.textContent()).toBe(wrongPassword);

    // Kein Session-Cookie nach Fehlversuchen.
    const cookies = await page.context().cookies();
    expect(cookies.filter((cookie) => cookie.name.includes('ipam_session'))).toEqual([]);
  });

  test('Anmelden, Session-Cookie, Abmelden', async ({ page }) => {
    await loginAs(page, 'readonly');
    await expect(page.getByRole('banner')).toContainText(USERS.readonly.displayName);

    const session = (await page.context().cookies()).find((cookie) =>
      cookie.name.includes('ipam_session'),
    );
    expect(session).toBeDefined();
    expect(session!.httpOnly).toBe(true);
    expect(session!.sameSite).toBe('Lax');
    expect(session!.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // Aus dem Skript der Seite ist das Cookie nicht lesbar.
    expect(await page.evaluate(() => document.cookie)).not.toContain(session!.value);

    await logout(page);
    await page.goto('/prefixes');
    await expect(page).toHaveURL(/\/login$/);
    // Das alte Cookie ist serverseitig beendet – auch wenn ein Angreifer es kopiert hätte.
    await page.context().addCookies([session!]);
    const replay = await apiCall(page, 'GET', '/api/v1/me');
    expect(replay.status()).toBe(401);
  });

  test('Rücksprungziel: nach der Anmeldung zur ursprünglich aufgerufenen Seite', async ({
    page,
  }) => {
    await page.goto('/customers');
    await expect(page).toHaveURL(/\/login$/);
    await page.getByLabel('E-Mail-Adresse').fill(USERS.operator.email);
    await page.getByLabel('Passwort', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
    await expect(page).toHaveURL(/\/customers$/);
    await expect(page.getByRole('heading', { name: 'Kunden', level: 1 })).toBeVisible();
  });

  test('Kunden landen im Portal, Betreiber in der Betreiber-Oberfläche', async ({ browser }) => {
    const kunde = await freshPage(browser);
    await loginAs(kunde, 'kundeBenutzer');
    await expect(kunde).toHaveURL(/\/portal$/);
    await expect(kunde.getByRole('heading', { level: 1 })).toContainText('Alpha GmbH');
    await kunde.context().close();
  });
});

test.describe('Zwei-Faktor (TOTP, optional)', () => {
  test('einrichten, abmelden, mit Code anmelden', async ({ page }) => {
    test.setTimeout(180_000);
    const user = EXTRA_USERS.totp;
    await loginAs(page, user);
    await page.goto('/account/security');
    await page.getByRole('button', { name: 'Einrichten' }).click();
    const secret = (await page.locator('code').first().textContent())!.trim();
    expect(secret).toMatch(/^[A-Z2-7]{16,}$/);

    // Falscher Code aktiviert nichts.
    await page.getByLabel('Code aus der App').fill('000000');
    await page.getByRole('button', { name: 'Bestätigen und aktivieren' }).click();
    await expect(page.getByLabel('Code aus der App')).toBeVisible();

    await page.getByLabel('Code aus der App').fill(totpCode(secret));
    await page.getByRole('button', { name: 'Bestätigen und aktivieren' }).click();
    // Recovery-Codes werden einmalig gezeigt.
    await expect(page.getByRole('main')).toContainText(/Recovery-Codes/i);
    await page.reload();
    await expect(page.getByRole('main')).toContainText(/Aktiv seit/);

    await logout(page);

    // Passwort allein genügt nicht mehr.
    await fillLogin(page, user.email, PASSWORD);
    await expect(page).toHaveURL(/\/login\/2fa/);
    const halfway = await apiCall(page, 'GET', '/api/v1/me');
    expect(halfway.status()).toBe(401);
    await page.goto('/prefixes');
    await expect(page).not.toHaveURL(/\/prefixes$/);

    await page.goto('/login/2fa');
    const code = page.getByRole('textbox').first();
    await code.fill('000000');
    await page.getByRole('button', { name: /Bestätigen|Anmelden|Weiter/ }).click();
    await expect(page).toHaveURL(/\/login\/2fa/);
    await expect(page.getByRole('alert').first()).toBeVisible();

    // Ein bereits benutzter Zeitschritt gilt nicht erneut – also den nächsten abwarten.
    await code.fill(await nextTotpCode(secret));
    await page.getByRole('button', { name: /Bestätigen|Anmelden|Weiter/ }).click();
    await expect(page).toHaveURL(/:\d+\/$/);
    await expect(page.getByRole('banner')).toContainText(user.displayName);
  });
});

test.describe('Einladung per Mail', () => {
  test('Superadmin lädt einen Betreiber ein; der setzt sein Passwort und ist angemeldet', async ({
    browser,
  }) => {
    const email = `eingeladen-${Date.now()}@e2e.example.test`;
    const admin = await pageFor(browser, 'superadmin');
    await admin.goto('/admin/users');
    await admin.getByRole('button', { name: 'Benutzer anlegen' }).click();
    const dialog = admin.getByRole('dialog', { name: 'Benutzer anlegen' });
    await dialog.getByLabel('Anzeigename').fill('Ines Eingeladen');
    await dialog.getByLabel('E-Mail-Adresse').fill(email);
    await dialog.getByRole('button', { name: 'Rolle hinzufügen' }).click();
    await dialog.getByLabel('Rolle').selectOption({ label: 'Operator' });
    await dialog.getByRole('button', { name: 'Benutzer anlegen' }).click();
    await expect(dialog).toBeHidden();
    await expect(admin.getByRole('table', { name: 'Benutzer und Rollen' })).toContainText(email);
    await expect(
      admin.getByRole('row').filter({ hasText: email }).getByText('Eingeladen', { exact: true }),
    ).toBeVisible();

    const mail = await waitForMail(email);
    const invite = linkPath(mail, '/invite/');
    // Der Link trägt ein langes Zufalls-Token; die Mail nennt kein Passwort.
    expect(invite).toMatch(/^\/invite\/[A-Za-z0-9_-]{40,}$/);

    const guest = await freshPage(browser);
    // Vor der Annahme ist keine Anmeldung möglich.
    await fillLogin(guest, email, NEW_PASSWORD);
    await expect(guest.getByTestId('login-error')).toContainText(LOGIN_FAILED);

    await guest.goto(invite);
    await expect(guest.getByRole('heading', { name: 'Einladung annehmen' })).toBeVisible();
    const password = guest.getByLabel(/^(Neues )?Passwort$/);
    const repeat = guest.getByLabel(/wiederholen|bestätigen/i);
    const submit = guest.getByRole('button', {
      name: /Passwort festlegen|Konto aktivieren|Speichern|annehmen/i,
    });

    // Häufige Passwörter (gebündelte Top-100k-Sperrliste) und ein zu kurzes werden abgelehnt.
    for (const [weak, message] of [
      ['manchesterunited', 'zu verbreitet'],
      ['Liverpool2024!', 'zu verbreitet'],
      ['kurz', 'zu kurz'],
    ] as const) {
      await password.fill(weak);
      await repeat.fill(weak);
      if (await submit.isEnabled()) await submit.click();
      await expect(guest.locator('body'), weak).toContainText(message);
      await expect(guest).toHaveURL(/\/invite\//);
    }

    await password.fill(NEW_PASSWORD);
    await repeat.fill(NEW_PASSWORD);
    await submit.click();
    await expect(guest).toHaveURL(/:\d+\/(account\/security.*)?$/);
    await guest.goto('/');
    await expect(guest.getByRole('banner')).toContainText('Ines Eingeladen');
    // Rolle Operator: Kunden sichtbar, Administration nicht.
    const nav = guest.getByRole('navigation', { name: 'Hauptnavigation' });
    await expect(nav.getByRole('link', { name: 'Kunden' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Benutzer und Rollen' })).toHaveCount(0);

    // Der Link ist verbraucht.
    const second = await freshPage(browser);
    await second.goto(invite);
    await expect(second.locator('body')).toContainText(
      'ungültig, abgelaufen oder wurde bereits verwendet',
    );
    await second.context().close();

    // Anmeldung mit dem selbst gesetzten Passwort.
    await logout(guest);
    await fillLogin(guest, email, NEW_PASSWORD);
    await expect(guest).toHaveURL(/:\d+\/$/);
    await guest.context().close();
    await admin.context().close();
  });

  test('Kunde-Admin lädt einen Benutzer seines Kunden ein; der sieht nur dessen Netze', async ({
    browser,
  }) => {
    const email = `neu-${Date.now()}@alpha.example.test`;
    const admin = await pageFor(browser, 'kundeAdmin');
    await admin.goto('/portal/users');
    await admin.getByRole('button', { name: 'Benutzer einladen' }).click();
    const dialog = admin.getByRole('dialog');
    await dialog
      .getByLabel(/Anzeigename|Name/)
      .first()
      .fill('Nora Neu');
    await dialog.getByLabel('E-Mail-Adresse').fill(email);
    await dialog.getByRole('button', { name: /einladen|anlegen/i }).click();
    await expect(dialog).toBeHidden();
    await expect(admin.getByRole('table', { name: 'Benutzer' })).toContainText(email);

    const mail = await waitForMail(email);
    const guest = await freshPage(browser);
    await guest.goto(linkPath(mail, '/invite/'));
    await guest.getByLabel(/^(Neues )?Passwort$/).fill(NEW_PASSWORD);
    await guest.getByLabel(/wiederholen|bestätigen/i).fill(NEW_PASSWORD);
    await guest
      .getByRole('button', { name: /Passwort festlegen|Konto aktivieren|Speichern|annehmen/i })
      .click();
    await expect(guest).toHaveURL(/\/portal/);
    await guest.goto('/portal/networks');
    await expect(guest.getByRole('table')).toContainText('10.20.1.0/24');
    await expect(guest.getByRole('main')).not.toContainText('10.20.2.0/24');
    // Kein Zugang zur Betreiber-Oberfläche.
    await guest.goto('/prefixes');
    await expect(guest).toHaveURL(/\/portal$/);
    await guest.context().close();
    await admin.context().close();
  });
});

test.describe('Passwort-Reset', () => {
  test('Link per Mail; danach gelten altes Passwort und alte Sessions nicht mehr', async ({
    browser,
  }) => {
    const user = EXTRA_USERS.reset;
    // Eine laufende Session auf einem anderen Gerät.
    const other = await freshPage(browser);
    await loginAs(other, user);

    const page = await freshPage(browser);
    await page.goto('/login');
    await page.getByRole('link', { name: 'Passwort vergessen?' }).click();
    await expect(page.getByRole('heading', { name: 'Passwort vergessen' })).toBeVisible();

    // Unbekannte Adresse: dieselbe Antwort, keine Mail (keine Konten-Enumeration).
    const SENT = 'Falls ein passendes Konto existiert, ist ein Link unterwegs';
    await page.getByLabel('E-Mail-Adresse').fill('niemand@alpha.example.test');
    await page.getByRole('button', { name: 'Link anfordern' }).click();
    await expect(page.locator('body')).toContainText(SENT);
    const unknownText = await page.locator('body').innerText();

    await page.goto('/forgot-password');
    const requestedAt = new Date(Date.now() - 2_000);
    await page.getByLabel('E-Mail-Adresse').fill(user.email);
    await page.getByRole('button', { name: 'Link anfordern' }).click();
    await expect(page.locator('body')).toContainText(SENT);
    expect(await page.locator('body').innerText()).toBe(unknownText);

    const mail = await waitForMail(user.email, { after: requestedAt });
    const reset = linkPath(mail, '/reset-password/');
    await expect(waitForMail('niemand@alpha.example.test', { timeoutMs: 1_500 })).rejects.toThrow();

    await page.goto(reset);
    await expect(page.getByRole('heading', { name: 'Neues Passwort festlegen' })).toBeVisible();
    await page.getByLabel(/^(Neues )?Passwort$/).fill(NEW_PASSWORD);
    await page.getByLabel(/wiederholen|bestätigen/i).fill(NEW_PASSWORD);
    await page.getByRole('button', { name: 'Passwort speichern' }).click();
    await expect(page.locator('body')).toContainText(
      'Ihr Passwort wurde geändert. Alle bisherigen Sitzungen wurden abgemeldet.',
    );

    // Die Session auf dem anderen Gerät ist beendet.
    await other.goto('/portal/networks');
    await expect(other).toHaveURL(/\/login$/);
    await other.context().close();

    // Altes Passwort gilt nicht mehr, das neue schon.
    const fresh = await freshPage(browser);
    await fillLogin(fresh, user.email, PASSWORD);
    await expect(fresh.getByTestId('login-error')).toContainText(LOGIN_FAILED);
    await fillLogin(fresh, user.email, NEW_PASSWORD);
    await expect(fresh).toHaveURL(/\/portal$/);
    await fresh.context().close();

    // Der Link ist einmalig.
    await page.context().clearCookies();
    await page.goto(reset);
    await expect(page.locator('body')).toContainText(
      'ungültig, abgelaufen oder wurde bereits verwendet',
    );
    await page.context().close();
  });
});

test.describe('Benutzer sperren', () => {
  test('beendet die laufende Session und verhindert die Anmeldung', async ({ browser }) => {
    const user = EXTRA_USERS.wirdGesperrt;
    const victim = await freshPage(browser);
    await loginAs(victim, user);
    await victim.goto('/customers');
    await expect(victim.getByRole('heading', { name: 'Kunden', level: 1 })).toBeVisible();

    const admin = await pageFor(browser, 'superadmin');
    await admin.goto('/admin/users');
    await admin.getByRole('link', { name: user.displayName }).click();
    await expect(admin.getByRole('heading', { name: user.displayName, level: 1 })).toBeVisible();
    await admin.getByRole('button', { name: 'Deaktivieren' }).click();
    const confirm = admin.getByRole('alertdialog').or(admin.getByRole('dialog'));
    if (await confirm.isVisible().catch(() => false)) {
      await confirm.getByRole('button', { name: /Deaktivieren|Bestätigen/ }).click();
    }
    await expect(admin.getByRole('main')).toContainText('Deaktiviert');

    // Nächster Seitenaufruf und nächster API-Request des gesperrten Benutzers scheitern.
    const api = await apiCall(victim, 'GET', '/api/v1/customers');
    expect(api.status()).toBe(401);
    await victim.goto('/prefixes');
    await expect(victim).toHaveURL(/\/login$/);
    await victim.context().close();

    const again = await freshPage(browser);
    await fillLogin(again, user.email, PASSWORD);
    await expect(again.getByTestId('login-error')).toContainText(LOGIN_FAILED);
    await expect(again).toHaveURL(/\/login$/);
    await again.context().close();
    await admin.context().close();
  });
});
