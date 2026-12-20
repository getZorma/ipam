import { defineConfig, devices } from '@playwright/test';
import {
  BASE_URL,
  DATABASE_ADMIN_URL,
  PORT,
  SERVER_MODE,
  serverEnv,
} from './tests/e2e/support/env';

/**
 * E2E-Abläufe je Rolle (AP-17) – gegen echte Daten und mit echtem Passwort-Login.
 *
 *   pnpm dev:services                 MariaDB und Mailpit (deploy/compose.dev.yml)
 *   pnpm test:e2e                     startet den Server selbst (`next dev`, Port E2E_PORT)
 *   E2E_SERVER=start pnpm test:e2e    gegen den Produktions-Build (vorher `pnpm build`) – so in CI
 *
 * Ablauf: `webServer` (tests/e2e/support/server.mjs: Datenbank `ipam_e2e_<port>` anlegen und
 * migrieren, Server ohne Dev-Attrappe und ohne UI-Mocks starten) → `globalSetup` (Daten leeren,
 * eigener Seed über die REST-API) → Projekt `setup` (je Rolle einmal über das Login-Formular
 * anmelden, Session speichern) → Projekt `chromium`.
 *
 * Die Tests teilen sich eine Datenbank und bauen teils aufeinander auf – deshalb ein Worker.
 * Variablen: tests/e2e/support/env.ts.
 */
export default defineConfig({
  testDir: './tests/e2e',
  outputDir: './test-results',
  globalSetup: './tests/e2e/support/global-setup.ts',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }], ['list']] : 'list',
  use: {
    baseURL: BASE_URL,
    locale: 'de-DE',
    timezoneId: 'Europe/Berlin',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    actionTimeout: 20_000,
    navigationTimeout: 60_000,
  },
  projects: [
    { name: 'setup', testMatch: /auth\.setup\.ts$/ },
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
      dependencies: ['setup'],
      testMatch: /\.spec\.ts$/,
    },
  ],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: 'node tests/e2e/support/server.mjs',
        // Antwortet ohne Datenbank und ohne Anmeldung – der Seed folgt erst in `globalSetup`.
        url: `${BASE_URL}/api/health/live`,
        reuseExistingServer: !process.env.CI,
        timeout: 180_000,
        stdout: 'ignore',
        stderr: 'pipe',
        env: {
          ...serverEnv(),
          E2E_PORT: String(PORT),
          E2E_SERVER: SERVER_MODE,
          E2E_DATABASE_ADMIN_URL: DATABASE_ADMIN_URL,
        },
      },
});
