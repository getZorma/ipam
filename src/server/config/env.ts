/**
 * Konfiguration aus Umgebungsvariablen (B §3.10, mit den Entscheidungen des Gesamtplans:
 * SMTP_SECURITY statt SMTP_TLS, 2FA optional, Entra optional).
 *
 * Secrets kommen in Produktion als Docker-Secret: `<NAME>_FILE` zeigt auf die Datei und hat
 * Vorrang vor `<NAME>`. Die Auswertung ist lazy und wird gecacht; Tests rufen `resetEnvCache()`.
 */
import 'server-only';
import { readFileSync } from 'node:fs';
import { z } from 'zod';

const bool = (fallback: boolean) =>
  z
    .enum(['true', 'false', '1', '0'])
    .optional()
    .transform((v) => (v === undefined ? fallback : v === 'true' || v === '1'));

const int = (fallback: number, min = 0) => z.coerce.number().int().min(min).default(fallback);

export const SMTP_SECURITY_MODES = ['none', 'starttls', 'tls'] as const;
export type SmtpSecurity = (typeof SMTP_SECURITY_MODES)[number];

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  /** Öffentliche URL (Cookies, Redirects, Origin-Check, Links in Mails). */
  BASE_URL: z.url().default('http://localhost:3000'),
  TRUST_PROXY_HOPS: int(1),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  // Datenbank: DATABASE_URL oder DB_HOST/DB_PORT/DB_NAME/DB_USER/DB_PASSWORD(_FILE)
  DATABASE_URL: z.string().optional(),
  DB_HOST: z.string().default('mariadb'),
  DB_PORT: int(3306, 1),
  DB_NAME: z.string().default('ipam'),
  DB_USER: z.string().default('ipam_app'),
  DB_PASSWORD: z.string().optional(),
  DB_POOL_SIZE: int(10, 1),
  /** Nur Entwicklung: Migrationen beim App-Start einspielen. In Produktion nie. */
  MIGRATE_ON_START: bool(false),

  // Schlüsselmaterial
  /** HKDF-Quelle für Cookie-/CSRF-/Action-Schlüssel. */
  APP_SECRET_KEY: z.string().min(32).optional(),
  /** Keyring für TOTP-, Entra- und sonstige Secrets (AES-256-GCM). */
  APP_ENCRYPTION_KEY: z.string().min(32).optional(),

  // Sessions
  SESSION_IDLE_HOURS: int(8, 1),
  SESSION_ABSOLUTE_HOURS: int(168, 1),
  SESSION_ENTRA_ABSOLUTE_HOURS: int(12, 1),

  // Login-Wege. Lokale Konten sind immer verfügbar (Gesamtplan §1) – es gibt bewusst
  // keinen Schalter, der sie abschaltet. 2FA-Erzwingung liegt in der DB
  // (customers.require_2fa, system_state `auth_policy`).
  AUTH_PASSWORD_MIN_LENGTH: int(12, 8),
  AUTH_HIBP_CHECK: bool(false),

  // Entra (optional) – nur Erstbefüllung von `auth_providers` durch setup.sh
  ENTRA_TENANT_ID: z.string().optional(),
  ENTRA_CLIENT_ID: z.string().optional(),
  ENTRA_CLIENT_SECRET: z.string().optional(),
  ENTRA_JIT_DEFAULT_ROLE: z.string().optional(),
  ENTRA_DOMAIN_HINTS: z.string().optional(),
  /** Nur Entwicklung/Test: Issuer des Mock-OIDC-Servers statt login.microsoftonline.com. */
  ENTRA_ISSUER_OVERRIDE: z.url().optional(),

  // Mail
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: int(587, 1),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  SMTP_FROM: z.string().optional(),
  /** none = unverschlüsselt · starttls = STARTTLS erzwingen · tls = implizites TLS (Port 465). */
  SMTP_SECURITY: z.enum(SMTP_SECURITY_MODES).default('starttls'),

  // Updater
  UPDATE_CHANNEL: z.enum(['stable', 'beta']).default('stable'),
  UPDATE_CHECK_ENABLED: bool(true),
  UPDATE_MANIFEST_BASE_URL: z.url().default('https://github.com/getZorma/ipam/releases'),
  UPDATER_URL: z.url().default('http://updater:9000'),
  UPDATER_TOKEN: z.string().optional(),

  AUDIT_RETENTION_DAYS: int(365, 0),

  // Nur Entwicklung: Auth-Attrappe aus AP-00 (siehe src/server/auth/dev-auth.ts)
  IPAM_DEV_AUTH: bool(false),
  IPAM_DEV_ACTOR: z.string().optional(),
});

export type Env = z.infer<typeof envSchema>;

/** Variablen, die alternativ als `<NAME>_FILE` (Docker-Secret) übergeben werden können. */
export const FILE_BACKED_VARS = [
  'DB_PASSWORD',
  'APP_SECRET_KEY',
  'APP_ENCRYPTION_KEY',
  'ENTRA_CLIENT_SECRET',
  'SMTP_PASSWORD',
  'UPDATER_TOKEN',
] as const;

function withSecretFiles(source: NodeJS.ProcessEnv): Record<string, string | undefined> {
  const result: Record<string, string | undefined> = { ...source };
  for (const name of FILE_BACKED_VARS) {
    const file = source[`${name}_FILE`];
    if (file) result[name] = readFileSync(file, 'utf8').trim();
  }
  // Leere Strings (z. B. aus .env) zählen als „nicht gesetzt“.
  for (const [key, value] of Object.entries(result)) {
    if (value === '') delete result[key];
  }
  return result;
}

let cached: Env | undefined;

export function getEnv(): Env {
  cached ??= envSchema.parse(withSecretFiles(process.env));
  return cached;
}

export function resetEnvCache(): void {
  cached = undefined;
}

export const isProduction = () => getEnv().NODE_ENV === 'production';

/** Verbindungsdaten der App (Benutzer `ipam_app`, nur DML). */
export function getDbConnectionConfig(): {
  host: string;
  port: number;
  user: string;
  password: string | undefined;
  database: string;
} {
  const env = getEnv();
  if (env.DATABASE_URL) {
    const url = new URL(env.DATABASE_URL);
    return {
      host: url.hostname,
      port: url.port ? Number(url.port) : 3306,
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      database: url.pathname.replace(/^\//, ''),
    };
  }
  return {
    host: env.DB_HOST,
    port: env.DB_PORT,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    database: env.DB_NAME,
  };
}
