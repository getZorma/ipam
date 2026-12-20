/**
 * Hilfen für die Auth-Integrationstests (AP-B1): Ersatz für `next/headers` (Cookies und Header
 * eines Requests) sowie Benutzer mit Passwort.
 *
 * In der Testdatei:
 *
 *   vi.mock('next/headers', async () => (await import('./support')).nextHeadersMock());
 *   vi.mock('@/server/auth/totp-service', async () => (await import('./support')).totpServiceModule());
 *
 * Die Dienste anderer Pakete (TOTP und API-Tokens aus AP-B3, Entra aus AP-B2, Mail aus AP-B3)
 * werden als Modul ersetzt: `vi.spyOn` greift bei den Proxy-Stubs aus AP-00 nicht, und die
 * Tests bleiben so unabhängig davon, ob das jeweilige Paket schon gemergt ist. Ohne weitere
 * Vorgabe verhalten sich die Ersatzdienste wie die Stubs (`not implemented: AP-xx`).
 */
import { hash as argon2Hash } from '@node-rs/argon2';
import { eq, sql } from 'drizzle-orm';
import { type Mock, vi } from 'vitest';
import type { RequestMeta } from '@/server/contracts/auth';
import type { UserType } from '@/server/contracts/enums';
import { getDb } from '@/server/db/client';
import { auditLog, rateLimitBuckets, sessions, type users } from '@/server/db/schema';
import { NotImplementedError } from '@/server/errors';
import { createUser } from '@tests/factories';

interface CookieOptions {
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: string;
  path?: string;
  expires?: Date;
  maxAge?: number;
}

/** Cookie-Speicher eines „Browsers“: verhält sich wie `cookies()` in Actions/Route Handlers. */
export class CookieJar {
  private readonly values = new Map<string, { value: string; options: CookieOptions }>();

  get(name: string): { name: string; value: string } | undefined {
    const entry = this.values.get(name);
    return entry ? { name, value: entry.value } : undefined;
  }

  has(name: string): boolean {
    return this.values.has(name);
  }

  set(
    nameOrCookie: string | ({ name: string; value: string } & CookieOptions),
    value?: string,
    options: CookieOptions = {},
  ): void {
    const cookie =
      typeof nameOrCookie === 'string'
        ? { name: nameOrCookie, value: value ?? '', ...options }
        : nameOrCookie;
    const { name, value: cookieValue, ...cookieOptions } = cookie;
    const expired =
      cookieOptions.maxAge === 0 ||
      (cookieOptions.expires !== undefined && cookieOptions.expires.getTime() <= Date.now());
    // Wie ein Browser: abgelaufene Cookies verschwinden.
    if (expired || cookieValue === '') this.values.delete(name);
    else this.values.set(name, { value: cookieValue, options: cookieOptions });
  }

  delete(name: string): void {
    this.values.delete(name);
  }

  /** Attribute, mit denen das Cookie gesetzt wurde. */
  options(name: string): CookieOptions | undefined {
    return this.values.get(name)?.options;
  }

  value(name: string): string | undefined {
    return this.values.get(name)?.value;
  }

  names(): string[] {
    return [...this.values.keys()];
  }

  clear(): void {
    this.values.clear();
  }
}

/** Zustand des aktuellen „Requests“; Tests setzen Cookies/Header direkt. */
export const requestScope = {
  jar: new CookieJar(),
  headers: new Headers(),
};

export function nextHeadersMock() {
  return {
    cookies: async () => requestScope.jar,
    headers: async () => requestScope.headers,
  };
}

/** Neuer Browser: keine Cookies, keine besonderen Header. */
export function resetRequestScope(): void {
  requestScope.jar = new CookieJar();
  requestScope.headers = new Headers();
}

let requestCounter = 0;

export function meta(ip: string | null = '203.0.113.10', userAgent = 'vitest'): RequestMeta {
  return { ip, userAgent, requestId: `test-req-${++requestCounter}` };
}

export const PASSWORD = 'Marmelade-Fahrrad-Wolke-73';

/**
 * Argon2id mit kleinen Parametern – schnell in Tests. `needsRehash()` meldet solche Hashes als
 * veraltet; Tests, die das stört, nutzen {@link strongHash}.
 */
export const weakHash = (password = PASSWORD) =>
  argon2Hash(password, { algorithm: 2, memoryCost: 1024, timeCost: 1, parallelism: 1 });

export const strongHash = (password = PASSWORD) =>
  argon2Hash(password, { algorithm: 2, memoryCost: 65_536, timeCost: 3, parallelism: 1 });

let strongHashCache: Promise<string> | undefined;
/** Ein Hash mit den Produktionsparametern für `PASSWORD` (einmal je Testdatei gerechnet). */
export const sharedStrongHash = () => (strongHashCache ??= strongHash());

export async function createLoginUser(
  overrides: Partial<typeof users.$inferInsert> & {
    type?: UserType;
    password?: string | null;
  } = {},
) {
  const { password, ...rest } = overrides;
  const passwordHash =
    password === null ? null : password ? await strongHash(password) : await sharedStrongHash();
  return createUser({ passwordHash, ...rest });
}

export const sessionRows = (userId: number) =>
  getDb().select().from(sessions).where(eq(sessions.userId, userId));

export const allSessionRows = () => getDb().select().from(sessions);

export async function auditActions(action?: string) {
  const rows = await getDb().select().from(auditLog).orderBy(auditLog.id);
  return action ? rows.filter((row) => row.action === action) : rows;
}

export async function clearRateLimits(): Promise<void> {
  await getDb().delete(rateLimitBuckets);
}

/** Verschiebt alle Rate-Limit-Buckets in die Vergangenheit („die Zeit vergeht“). */
export async function ageRateLimits(seconds: number): Promise<void> {
  await getDb().execute(sql`
    UPDATE rate_limit_buckets
    SET window_start = window_start - INTERVAL ${seconds} SECOND,
        blocked_until = blocked_until - INTERVAL ${seconds} SECOND
  `);
}

// --- Ersatzdienste anderer Pakete -------------------------------------------------------

function stubService<const M extends string>(
  workPackage: string,
  name: string,
  methods: readonly M[],
) {
  const service = Object.fromEntries(methods.map((method) => [method, vi.fn()])) as Record<M, Mock>;
  const reset = () => {
    for (const method of methods) {
      service[method].mockReset();
      service[method].mockImplementation(() => {
        throw new NotImplementedError(workPackage, `${name}.${method}`);
      });
    }
  };
  reset();
  return { service, reset };
}

const totp = stubService('AP-B3', 'totpService', [
  'status',
  'isRequiredFor',
  'beginSetup',
  'confirmSetup',
  'disable',
  'regenerateRecoveryCodes',
  'verify',
  'adminReset',
]);
const entra = stubService('AP-B2', 'entraService', ['isEnabled']);
const apiToken = stubService('AP-B3', 'apiTokenService', [
  'list',
  'create',
  'revoke',
  'authenticate',
]);
const mail = stubService('AP-B3', 'mailer', ['isConfigured', 'send', 'verify']);

export const totpMock = totp.service;
export const entraMock = entra.service;
export const apiTokenMock = apiToken.service;
export const mailerMock = mail.service;

export const totpServiceModule = () => ({ totpService: totpMock });
export const entraServiceModule = () => ({ entraService: entraMock });
export const apiTokenServiceModule = () => ({ apiTokenService: apiTokenMock });
export const mailerModule = () => ({ mailer: mailerMock });

/** Zurück zum Verhalten der Stubs (in `beforeEach`). */
export function resetServiceMocks(): void {
  totp.reset();
  entra.reset();
  apiToken.reset();
  mail.reset();
}

/** 2FA ist für das Konto eingerichtet; `code` ist der einzig gültige Code. */
export function enableTotp(options: { code?: string; required?: boolean } = {}): void {
  totpMock.status.mockResolvedValue({
    enabled: true,
    confirmedAt: new Date().toISOString(),
    recoveryCodesLeft: 10,
    required: options.required ?? false,
  });
  totpMock.isRequiredFor.mockResolvedValue(options.required ?? false);
  totpMock.verify.mockImplementation(async (_userId: number, given: string) => ({
    ok: given === (options.code ?? '123456'),
    usedRecoveryCode: false,
  }));
}
