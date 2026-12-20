import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.E2E_PORT ?? 3100);
const baseURL = process.env.E2E_BASE_URL ?? `http://localhost:${port}`;

/**
 * E2E-Grundgerüst (AP-00). Abläufe je Rolle und die Sicherheits-Suite liefert AP-17.
 *
 * Bis AP-B1 fertig ist, meldet sich ein Test über die Dev-Attrappe an
 * (`tests/e2e/support/login.ts` → `/api/dev/login?as=<rolle>`); der Server läuft dafür mit
 * `IPAM_DEV_AUTH=1`. Voraussetzung: `pnpm dev:services && pnpm db:migrate`.
 */
export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL,
    locale: 'de-DE',
    timezoneId: 'Europe/Berlin',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: `pnpm exec next dev -p ${port}`,
        url: `${baseURL}/login`,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
        env: {
          IPAM_DEV_AUTH: '1',
          IPAM_UI_MOCKS: '1',
          BASE_URL: baseURL,
          DATABASE_URL: process.env.DATABASE_URL ?? 'mysql://ipam:ipam@127.0.0.1:3307/ipam',
        },
      },
});
