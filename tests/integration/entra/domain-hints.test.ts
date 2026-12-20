/**
 * `entraService.domainHints()` – Grundlage der direkten Weiterleitung auf der Login-Seite.
 * Ohne Akteur aufrufbar; leer, solange Entra nicht konfiguriert oder abgeschaltet ist.
 * Braucht keinen OIDC-Server: gelesen wird nur `auth_providers.settings`; die Discovery-Prüfung
 * beim Speichern ist ersetzt.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';

process.env.APP_ENCRYPTION_KEY ??= 'test-encryption-key-0123456789-abcdefghijklmnop';

vi.mock('@/server/auth/entra/cookies', () => ({
  setSessionCookie: vi.fn(async () => {}),
  setOidcStateCookie: vi.fn(async () => {}),
  clearOidcStateCookie: vi.fn(async () => {}),
  readOidcStateCookie: vi.fn(async () => undefined),
  OIDC_STATE_MAX_AGE_SECONDS: 600,
  isSecureContext: () => false,
}));
vi.mock('@/server/auth/entra/oidc', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  getOidcConfiguration: vi.fn(async () => ({})),
}));
vi.mock('@/server/auth/entra/current-session', () => ({ currentSession: vi.fn(async () => null) }));
vi.mock('@/server/auth/session-service', () => ({
  sessionService: {
    create: vi.fn(),
    markReauthenticated: vi.fn(async () => {}),
    revokeAllForUser: vi.fn(async () => 0),
  },
}));

const { entraService, normalizeDomainHints } = await import('@/server/auth/entra-service');
const { assignRole, createUser, staffActor } = await import('@tests/factories');

const superadmin = staffActor('superadmin');
const TENANT_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const CLIENT_ID = 'cccccccc-0000-4000-8000-000000000002';

const save = (enabled: boolean, domainHints: string[]) =>
  entraService.saveProvider(superadmin, {
    enabled,
    tenantId: TENANT_ID,
    clientId: CLIENT_ID,
    clientSecret: 'super-geheimes-client-secret',
    secretExpiresAt: null,
    settings: { useAppRoles: true, useGroups: false, jitDefaultRole: null, domainHints },
  });

beforeAll(async () => {
  // Notfallzugang: Entra lässt sich nur aktivieren, wenn ein lokaler Superadmin existiert.
  const admin = await createUser({ email: 'root@example.test', passwordHash: '$argon2id$dummy' });
  await assignRole(admin.id, 'superadmin');
});

describe('entraService.domainHints()', () => {
  it('ohne Konfiguration: leer', async () => {
    expect(await entraService.domainHints()).toEqual([]);
  });

  it('aktiv: Domains aus den Einstellungen – klein, ohne @, ohne Dubletten', async () => {
    await save(true, ['Firma.DE', '@zorma.example', 'firma.de']);
    expect(await entraService.domainHints()).toEqual(['firma.de', 'zorma.example']);
  });

  it('abgeschaltet: leer, obwohl Domains gespeichert sind; nach dem Einschalten wieder da', async () => {
    await save(false, ['firma.de']);
    expect(await entraService.isEnabled()).toBe(false);
    expect(await entraService.domainHints()).toEqual([]);
    await save(true, ['firma.de']);
    expect(await entraService.domainHints()).toEqual(['firma.de']);
  });
});

describe('normalizeDomainHints()', () => {
  it('verwirft Einträge, die keine Domain sind', () => {
    expect(
      normalizeDomainHints([
        '',
        ' ',
        'localhost',
        'a@b.de',
        'firma.de/pfad',
        '*.firma.de',
        'ok.io',
      ]),
    ).toEqual(['ok.io']);
  });
});
