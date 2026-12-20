/**
 * Je Rolle einmal über das echte Login-Formular anmelden und die Session speichern. Die
 * übrigen Tests starten damit angemeldet – so bleibt die Zahl der Logins je Lauf klein
 * (Rate-Limit je IP) und jede Rolle hat trotzdem einen echten Passwort-Login hinter sich.
 */
import { mkdirSync } from 'node:fs';
import { expect, test as setup } from '@playwright/test';
import { AUTH_DIR, type RoleKey, USERS, storageStatePath } from './support/env';
import { loginAs } from './support/login';

mkdirSync(AUTH_DIR, { recursive: true });

for (const role of Object.keys(USERS) as RoleKey[]) {
  setup(`Anmeldung als ${USERS[role].displayName} (${USERS[role].role})`, async ({ page }) => {
    await loginAs(page, role);
    await expect(page.getByRole('button', { name: 'Benutzermenü' })).toBeVisible();
    await page.context().storageState({ path: storageStatePath(role) });
  });
}
