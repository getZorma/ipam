/**
 * Umgebung der E2E-Tests (AP-17). Alles lässt sich über Variablen verschieben – mehrere
 * Worktrees auf einem Rechner brauchen je einen eigenen Port und bekommen damit auch eine
 * eigene Datenbank (`ipam_e2e_<port>`).
 *
 *   E2E_PORT                 Port des Servers (Standard 3100)
 *   E2E_BASE_URL             fertiger Server statt eigenem (dann ohne webServer; die Datenbank
 *                            hinter `E2E_DATABASE_URL` muss die dieses Servers sein)
 *   E2E_DATABASE_ADMIN_URL   mysql://root:…@host:port/ – Benutzer mit CREATE DATABASE
 *                            (Standard: TEST_DATABASE_URL, sonst die Dev-MariaDB auf 3307)
 *   E2E_DATABASE_URL         Datenbank der App (Standard: `ipam_e2e_<port>` auf dem Admin-Server)
 *   E2E_SMTP_PORT            SMTP-Port von Mailpit (Standard 1025)
 *   E2E_MAILPIT_URL          Mailpit-API (Standard http://127.0.0.1:8025)
 *   E2E_SERVER               dev (Standard) | start (Produktions-Build, vorher `pnpm build`)
 */
import path from 'node:path';

export const PORT = Number(process.env.E2E_PORT ?? 3100);
export const BASE_URL = process.env.E2E_BASE_URL ?? `http://localhost:${PORT}`;

const adminUrl = new URL(
  process.env.E2E_DATABASE_ADMIN_URL ??
    process.env.TEST_DATABASE_URL ??
    'mysql://root:root@127.0.0.1:3307/',
);
adminUrl.pathname = '/';
export const DATABASE_ADMIN_URL = adminUrl.toString();

function defaultDatabaseUrl(): string {
  const url = new URL(DATABASE_ADMIN_URL);
  url.pathname = `/ipam_e2e_${PORT}`;
  return url.toString();
}
export const DATABASE_URL = process.env.E2E_DATABASE_URL ?? defaultDatabaseUrl();
export const DATABASE_NAME = new URL(DATABASE_URL).pathname.replace(/^\//, '');

export const SMTP_PORT = Number(process.env.E2E_SMTP_PORT ?? 1025);
export const MAILPIT_URL = (process.env.E2E_MAILPIT_URL ?? 'http://127.0.0.1:8025').replace(
  /\/$/,
  '',
);

export const SERVER_MODE: 'dev' | 'start' = process.env.E2E_SERVER === 'start' ? 'start' : 'dev';

/** Umgebung des App-Servers – ohne Dev-Attrappe und ohne UI-Mocks: echte Daten, echter Login. */
export function serverEnv(): Record<string, string> {
  return {
    BASE_URL,
    DATABASE_URL,
    APP_SECRET_KEY: 'e2e-only-secret-key-change-me-0123456789abcdef',
    APP_ENCRYPTION_KEY: 'e2e-only-encryption-key-change-me-0123456789',
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: String(SMTP_PORT),
    SMTP_SECURITY: 'none',
    SMTP_FROM: 'Zorma IPAM <ipam@example.test>',
    UPDATE_CHECK_ENABLED: 'false',
    // Kein Updater in den E2E-Tests: nicht erreichbare Adresse statt eines fremden Dienstes.
    UPDATER_URL: 'http://127.0.0.1:9',
    UPDATER_TOKEN: 'e2e-only-updater-token-change-me-0123456789',
    TRUST_PROXY_HOPS: '1',
    LOG_LEVEL: process.env.E2E_LOG_LEVEL ?? 'warn',
    NEXT_TELEMETRY_DISABLED: '1',
    IPAM_DEV_AUTH: '',
    IPAM_UI_MOCKS: '',
  };
}

/** Ein Passwort für alle Testkonten – lang, nicht auf der Sperrliste, ohne Bezug zu den Namen. */
export const PASSWORD = 'Tintenfisch-Geige-Morgen-41';

/**
 * Zustand eines Laufs (Sessions je Rolle, IDs des Seeds). Liegt im Cache unter `node_modules/`:
 * von Git, Prettier und ESLint ohnehin ausgenommen, und Playwright räumt ihn nicht ab.
 */
export const AUTH_DIR = path.resolve(import.meta.dirname, '../../../node_modules/.cache/ipam-e2e');
export const WORLD_FILE = path.join(AUTH_DIR, 'world.json');

export type RoleKey =
  'superadmin' | 'netadmin' | 'operator' | 'readonly' | 'kundeAdmin' | 'kundeBenutzer';

export interface TestUser {
  email: string;
  displayName: string;
  role: 'superadmin' | 'netadmin' | 'operator' | 'readonly' | 'customer_admin' | 'customer_user';
  /** Kundennummer bei Kundenkonten. */
  customerNo?: string;
}

/** Je Rolle ein Konto; die Tests melden sich damit über das echte Login-Formular an. */
export const USERS: Record<RoleKey, TestUser> = {
  superadmin: {
    email: 'sa@e2e.example.test',
    displayName: 'Sabine Superadmin',
    role: 'superadmin',
  },
  netadmin: { email: 'na@e2e.example.test', displayName: 'Nils Netzadmin', role: 'netadmin' },
  operator: { email: 'op@e2e.example.test', displayName: 'Olga Operator', role: 'operator' },
  readonly: { email: 'ro@e2e.example.test', displayName: 'Rolf Leser', role: 'readonly' },
  kundeAdmin: {
    email: 'admin@alpha.example.test',
    displayName: 'Anna Alpha',
    role: 'customer_admin',
    customerNo: 'K-1001',
  },
  kundeBenutzer: {
    email: 'benutzer@alpha.example.test',
    displayName: 'Anton Alpha',
    role: 'customer_user',
    customerNo: 'K-1001',
  },
};

/** Weitere Konten für Abläufe, die ein Konto verändern (2FA, Sperre, Reset, anderer Mandant). */
export const EXTRA_USERS = {
  betaAdmin: {
    email: 'admin@beta.example.test',
    displayName: 'Berta Beta',
    role: 'customer_admin',
    customerNo: 'K-1002',
  },
  totp: { email: 'totp@e2e.example.test', displayName: 'Theo Totp', role: 'netadmin' },
  wirdGesperrt: {
    email: 'gesperrt@e2e.example.test',
    displayName: 'Gerd Gesperrt',
    role: 'operator',
  },
  reset: {
    email: 'reset@alpha.example.test',
    displayName: 'Rita Reset',
    role: 'customer_user',
    customerNo: 'K-1001',
  },
} as const satisfies Record<string, TestUser>;

export const storageStatePath = (role: RoleKey) => path.join(AUTH_DIR, `${role}.json`);
