import type { Page } from '@playwright/test';

/**
 * Anmeldung für E2E-Tests. Bis AP-B1 über die Dev-Attrappe; AP-17 stellt auf echte Logins um
 * (Passwort, 2FA, Entra gegen Mock-OIDC) – die Signatur bleibt.
 *
 * @param actor z. B. `superadmin`, `netadmin@site:1`, `customer_admin@customer:1`
 */
export async function loginAs(page: Page, actor: string): Promise<void> {
  await page.goto(`/api/dev/login?as=${encodeURIComponent(actor)}`);
}

export async function logout(page: Page): Promise<void> {
  await page.goto('/api/dev/login?as=none');
}
