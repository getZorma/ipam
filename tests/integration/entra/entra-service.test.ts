/**
 * AP-B2 – Entra/SSO gegen den Mock-OIDC-Server (deploy/compose.dev.yml) und echte MariaDB.
 *
 * Gemockt sind nur die Teile von AP-B1 (Session anlegen/Step-up) und das Setzen von Cookies
 * (next/headers existiert in Vitest nicht). OIDC (Discovery, PKCE, Signatur, iss/aud/nonce) läuft
 * echt gegen den Mock.
 */
import { and, eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

process.env.ENTRA_ISSUER_OVERRIDE ??= 'http://127.0.0.1:8090/entra';
process.env.APP_ENCRYPTION_KEY ??= 'test-encryption-key-0123456789-abcdefghijklmnop';

vi.mock('@/server/auth/entra/cookies', () => ({
  setSessionCookie: vi.fn(async () => {}),
  setOidcStateCookie: vi.fn(async () => {}),
  clearOidcStateCookie: vi.fn(async () => {}),
  readOidcStateCookie: vi.fn(async () => undefined),
  OIDC_STATE_MAX_AGE_SECONDS: 600,
  isSecureContext: () => false,
}));
vi.mock('@/server/auth/entra/current-session', () => ({ currentSession: vi.fn(async () => null) }));
vi.mock('@/server/auth/session-service', () => ({
  sessionService: {
    create: vi.fn(async (input: { userId: number }) => ({
      token: `token-${input.userId}`,
      session: { id: 1, userId: input.userId, absoluteExpiresAt: new Date(Date.now() + 3600e3) },
    })),
    markReauthenticated: vi.fn(async () => {}),
    revokeAllForUser: vi.fn(async () => 0),
  },
}));

const { entraService } = await import('@/server/auth/entra-service');
const { setSessionCookie } = await import('@/server/auth/entra/cookies');
const { currentSession } = await import('@/server/auth/entra/current-session');
const { sessionService } = await import('@/server/auth/session-service');
const { getDb } = await import('@/server/db/client');
const { authProviders, roleAssignments, userIdentities, users } =
  await import('@/server/db/schema');
const { resetOidcConfigCache } = await import('@/server/auth/entra/oidc');
const { staffActor, customerActor } = await import('@tests/factories');
const { assignRole, createCustomer, createSite, createUser } = await import('@tests/factories');
const { CLIENT_ID, TENANT_ID, auditActions, loginAtMock, meta, mockIsReachable } =
  await import('./helpers');

const reachable = await mockIsReachable();
const superadmin = staffActor('superadmin');

async function configure(settings: Record<string, unknown> = {}, enabled = true) {
  return entraService.saveProvider(superadmin, {
    enabled,
    tenantId: TENANT_ID,
    clientId: CLIENT_ID,
    clientSecret: 'super-geheimes-client-secret',
    secretExpiresAt: null,
    settings: {
      useAppRoles: true,
      useGroups: true,
      jitDefaultRole: null,
      domainHints: [],
      ...settings,
    },
  });
}

/** Vollständiger Login über den Mock: start → IdP → callback. */
async function entraLogin(
  claims: Record<string, unknown>,
  options: Parameters<typeof entraService.startLogin>[0] = {},
) {
  const { redirectUrl, stateCookie } = await entraService.startLogin(options);
  const params = await loginAtMock(redirectUrl, claims);
  return entraService.handleCallback(params, stateCookie, meta);
}

async function userByEmail(email: string) {
  const [row] = await getDb().select().from(users).where(eq(users.email, email));
  return row;
}

async function rolesOf(userId: number) {
  return getDb().select().from(roleAssignments).where(eq(roleAssignments.userId, userId));
}

let localAdminId: number;

beforeAll(async () => {
  // Notfallzugang: lokaler Superadmin (Voraussetzung zum Aktivieren).
  const admin = await createUser({ email: 'root@example.test', passwordHash: '$argon2id$dummy' });
  await assignRole(admin.id, 'superadmin');
  localAdminId = admin.id;
});

beforeEach(() => {
  vi.mocked(sessionService.create).mockClear();
  vi.mocked(setSessionCookie).mockClear();
  vi.mocked(currentSession).mockResolvedValue(null);
});

describe.skipIf(!reachable)('Entra optional', () => {
  it('ohne Konfiguration: kein Entra-Login, Callback meldet disabled', async () => {
    expect(await entraService.isEnabled()).toBe(false);
    await expect(entraService.startLogin({})).rejects.toMatchObject({ code: 'not_found' });
    expect(
      await entraService.handleCallback(new URLSearchParams('code=x&state=y'), undefined, meta),
    ).toEqual({ status: 'disabled' });
    const dto = await entraService.getProvider(superadmin);
    expect(dto).toMatchObject({ configured: false, enabled: false, hasClientSecret: false });
    expect(dto.redirectUri).toBe('http://localhost:3000/api/auth/entra/callback');
  });

  it('Konfiguration: nur Superadmin, Step-up, Secret verschlüsselt und nie im Audit', async () => {
    await expect(configure()).resolves.toBeDefined();
    await expect(
      entraService.saveProvider(staffActor('netadmin'), {
        enabled: false,
        tenantId: TENANT_ID,
        clientId: CLIENT_ID,
        settings: { useAppRoles: true, useGroups: false, jitDefaultRole: null, domainHints: [] },
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      entraService.saveProvider(staffActor('superadmin', { reauthAt: null }), {
        enabled: true,
        tenantId: TENANT_ID,
        clientId: CLIENT_ID,
        settings: { useAppRoles: true, useGroups: false, jitDefaultRole: null, domainHints: [] },
      }),
    ).rejects.toMatchObject({ code: 'reauth_required' });

    const [row] = await getDb().select().from(authProviders);
    expect(row!.clientSecretEnc).toBeTruthy();
    expect(row!.clientSecretEnc).not.toContain('super-geheimes');
    const entries = await auditActions('auth.provider.changed');
    expect(JSON.stringify(entries)).not.toContain('super-geheimes');
    expect(entries.at(-1)!.diff).toMatchObject({ clientSecretChanged: true });

    const dto = await entraService.getProvider(superadmin);
    expect(dto).toMatchObject({ configured: true, enabled: true, hasClientSecret: true });
    expect(await entraService.isEnabled()).toBe(true);
  });

  it('JIT-Standardrolle nur als Betreiberrolle mit globalem Scope', async () => {
    await expect(configure({ jitDefaultRole: 'customer_user' })).rejects.toMatchObject({
      code: 'validation_failed',
    });
  });

  it('abschaltbar und wieder einschaltbar; Secret bleibt erhalten', async () => {
    await entraService.saveProvider(superadmin, {
      enabled: false,
      tenantId: TENANT_ID,
      clientId: CLIENT_ID,
      settings: { useAppRoles: true, useGroups: true, jitDefaultRole: null, domainHints: [] },
    });
    expect(await entraService.isEnabled()).toBe(false);
    await expect(entraService.startLogin({})).rejects.toMatchObject({ code: 'not_found' });
    await entraService.saveProvider(superadmin, {
      enabled: true,
      tenantId: TENANT_ID,
      clientId: CLIENT_ID,
      settings: { useAppRoles: true, useGroups: true, jitDefaultRole: null, domainHints: [] },
    });
    expect(await entraService.isEnabled()).toBe(true);
  });
});

describe.skipIf(!reachable)('Entra-Login', () => {
  beforeAll(async () => {
    resetOidcConfigCache();
    await configure();
    await entraService.createMapping(superadmin, {
      claimType: 'app_role',
      claimValue: 'IPAM.NetAdmin',
      role: 'netadmin',
      scope: { type: 'global' },
    });
  });

  it('startLogin: PKCE S256, state, nonce, State-Cookie verschlüsselt', async () => {
    const { redirectUrl, stateCookie } = await entraService.startLogin({ returnTo: '/prefixes' });
    const url = new URL(redirectUrl);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('client_id')).toBe(CLIENT_ID);
    expect(url.searchParams.get('state')).toHaveLength(43);
    expect(url.searchParams.get('nonce')).toBeTruthy();
    expect(url.searchParams.get('scope')).toBe('openid profile email');
    expect(stateCookie).not.toContain(url.searchParams.get('state')!);

    const reauth = new URL((await entraService.startLogin({ reauth: true })).redirectUrl);
    expect(reauth.searchParams.get('prompt')).toBe('login');
    expect(reauth.searchParams.get('max_age')).toBe('0');
  });

  it('JIT: legt Betreiberkonto mit Entra-Rolle an und erzeugt eine Entra-Session', async () => {
    const result = await entraLogin(
      {
        oid: 'oid-jit-1',
        email: 'Neu.Admin@Example.test',
        name: 'Neu Admin',
        roles: ['IPAM.NetAdmin', 'Unbekannt'],
      },
      { returnTo: '/prefixes' },
    );
    expect(result).toEqual({ status: 'ok', redirectTo: '/prefixes' });

    const user = await userByEmail('neu.admin@example.test');
    expect(user).toMatchObject({ type: 'staff', status: 'active', passwordHash: null });
    expect(await rolesOf(user!.id)).toEqual([
      expect.objectContaining({ role: 'netadmin', scopeType: 'global', source: 'entra_app_role' }),
    ]);
    const [identity] = await getDb()
      .select()
      .from(userIdentities)
      .where(eq(userIdentities.userId, user!.id));
    expect(identity).toMatchObject({
      provider: 'entra',
      tenantId: TENANT_ID,
      subject: 'oid-jit-1',
    });

    expect(sessionService.create).toHaveBeenCalledWith(
      expect.objectContaining({ userId: user!.id, authMethod: 'entra', stage: 'active' }),
    );
    expect(setSessionCookie).toHaveBeenCalledWith(`token-${user!.id}`, expect.any(Date));
    const logins = await auditActions('auth.login.success');
    expect(logins.at(-1)).toMatchObject({ actorUserId: user!.id, authMethod: 'entra' });
  });

  it('Rollen-Sync: entzogene App-Rolle ⇒ Entra-Rollen weg, ohne manuelle Rolle kein Zugriff', async () => {
    const result = await entraLogin({ oid: 'oid-jit-1', email: 'neu.admin@example.test' });
    expect(result).toEqual({ status: 'no_access' });
    const user = await userByEmail('neu.admin@example.test');
    expect(await rolesOf(user!.id)).toEqual([]);
    expect(sessionService.create).not.toHaveBeenCalled();
    expect((await auditActions('auth.entra.denied')).at(-1)!.diff).toMatchObject({
      reason: 'no_roles',
    });
  });

  it('Rollen-Sync lässt manuelle Rollen unberührt', async () => {
    const user = await userByEmail('neu.admin@example.test');
    await assignRole(user!.id, 'readonly');
    const result = await entraLogin({
      oid: 'oid-jit-1',
      email: 'neu.admin@example.test',
      roles: ['IPAM.NetAdmin'],
    });
    expect(result.status).toBe('ok');
    const roles = await rolesOf(user!.id);
    expect(roles.map((r) => `${r.role}:${r.source}`).sort()).toEqual([
      'netadmin:entra_app_role',
      'readonly:manual',
    ]);
    // Nächster Login ohne App-Rolle: manuelle Rolle bleibt, Login klappt.
    expect((await entraLogin({ oid: 'oid-jit-1', email: 'neu.admin@example.test' })).status).toBe(
      'ok',
    );
    expect((await rolesOf(user!.id)).map((r) => r.role)).toEqual(['readonly']);
  });

  it('ohne Mapping und ohne JIT-Standardrolle: no_access, kein Konto, Audit auth.entra.denied', async () => {
    const before = (await auditActions('auth.entra.denied')).length;
    const result = await entraLogin({ oid: 'oid-nobody', email: 'nobody@example.test' });
    expect(result).toEqual({ status: 'no_access' });
    expect(await userByEmail('nobody@example.test')).toBeUndefined();
    const denied = await auditActions('auth.entra.denied');
    expect(denied).toHaveLength(before + 1);
    expect(denied.at(-1)).toMatchObject({ actorType: 'user', actorUserId: null });
    expect(denied.at(-1)!.diff).toMatchObject({ reason: 'no_mapping', oid: 'oid-nobody' });
  });

  it('JIT-Standardrolle greift ohne Mapping', async () => {
    await configure({ jitDefaultRole: 'readonly' });
    const result = await entraLogin({ oid: 'oid-default', email: 'default@example.test' });
    expect(result.status).toBe('ok');
    const user = await userByEmail('default@example.test');
    expect(await rolesOf(user!.id)).toEqual([
      expect.objectContaining({ role: 'readonly', scopeType: 'global', source: 'entra_app_role' }),
    ]);
    await configure({ jitDefaultRole: null });
  });

  it('Gruppen-Mapping (nur wenn Gruppen aktiv)', async () => {
    const site = await createSite();
    await entraService.createMapping(superadmin, {
      claimType: 'group',
      claimValue: '7f2b0a4e-0000-4000-8000-0000000000aa',
      role: 'operator',
      scope: { type: 'site', siteId: site.id },
    });
    const result = await entraLogin({
      oid: 'oid-group',
      email: 'group@example.test',
      groups: ['7f2b0a4e-0000-4000-8000-0000000000aa'],
    });
    expect(result.status).toBe('ok');
    const user = await userByEmail('group@example.test');
    expect(await rolesOf(user!.id)).toEqual([
      expect.objectContaining({ role: 'operator', siteId: site.id, source: 'entra_group' }),
    ]);
  });
});

describe.skipIf(!reachable)('Kontoverknüpfung und Konflikte', () => {
  beforeAll(async () => {
    await configure();
  });

  it('bestehendes Konto mit gleicher E-Mail: kein Auto-Link (account_exists)', async () => {
    const local = await createUser({ email: 'lokal@example.test', passwordHash: '$argon2id$x' });
    await assignRole(local.id, 'operator');
    const result = await entraLogin({
      oid: 'oid-attacker',
      email: 'LOKAL@example.test',
      roles: ['IPAM.NetAdmin'],
    });
    expect(result).toEqual({ status: 'account_exists' });
    const identities = await getDb()
      .select()
      .from(userIdentities)
      .where(eq(userIdentities.userId, local.id));
    expect(identities).toEqual([]);
    expect((await rolesOf(local.id)).map((r) => r.role)).toEqual(['operator']);
    expect(sessionService.create).not.toHaveBeenCalled();
  });

  it('vom Admin vorgemerkt: Verknüpfung beim Login, Vormerkung gelöscht, Audit', async () => {
    const pending = await createUser({ email: 'pending@example.test', entraLinkPending: true });
    await assignRole(pending.id, 'operator');
    const result = await entraLogin({ oid: 'oid-pending', email: 'pending@example.test' });
    expect(result.status).toBe('ok');
    const [user] = await getDb().select().from(users).where(eq(users.id, pending.id));
    expect(user!.entraLinkPending).toBe(false);
    const linked = await auditActions('auth.identity.linked');
    expect(linked.at(-1)).toMatchObject({ entityId: pending.id });
    expect(linked.at(-1)!.diff).toMatchObject({ via: 'admin_pending' });
  });

  it('deaktiviertes Konto oder gesperrter Kunde: disabled', async () => {
    const disabled = await createUser({ email: 'disabled@example.test', entraLinkPending: true });
    await assignRole(disabled.id, 'operator');
    expect((await entraLogin({ oid: 'oid-disabled', email: 'disabled@example.test' })).status).toBe(
      'ok',
    );
    await getDb().update(users).set({ status: 'disabled' }).where(eq(users.id, disabled.id));
    expect(await entraLogin({ oid: 'oid-disabled', email: 'disabled@example.test' })).toEqual({
      status: 'disabled',
    });

    const customer = await createCustomer({ status: 'suspended' });
    const kunde = await createUser({
      customerId: customer.id,
      email: 'kunde.gesperrt@example.test',
      entraLinkPending: true,
    });
    await assignRole(kunde.id, 'customer_user', { customerId: customer.id });
    expect(
      await entraLogin({ oid: 'oid-suspended', email: 'kunde.gesperrt@example.test' }),
    ).toEqual({ status: 'disabled' });
  });

  it('Kundenkonten erben nie Betreiberrollen', async () => {
    const customer = await createCustomer();
    await entraService.createMapping(superadmin, {
      claimType: 'app_role',
      claimValue: 'IPAM.Kunde',
      role: 'customer_admin',
      scope: { type: 'customer', customerId: customer.id },
    });
    const result = await entraLogin({
      oid: 'oid-kunde',
      email: 'kunde@example.test',
      roles: ['IPAM.Kunde'],
    });
    expect(result).toEqual({ status: 'ok', redirectTo: '/portal' });
    const user = await userByEmail('kunde@example.test');
    expect(user).toMatchObject({ type: 'customer', customerId: customer.id });

    // Später zusätzlich eine Betreiber-App-Rolle im Token: wird ignoriert.
    expect(
      (
        await entraLogin({
          oid: 'oid-kunde',
          email: 'kunde@example.test',
          roles: ['IPAM.Kunde', 'IPAM.NetAdmin'],
        })
      ).status,
    ).toBe('ok');
    expect((await rolesOf(user!.id)).map((r) => r.role)).toEqual(['customer_admin']);
  });

  it('fremder Tenant wird abgewiesen', async () => {
    const result = await entraLogin({
      oid: 'oid-foreign',
      email: 'foreign@example.test',
      tid: 'bbbbbbbb-0000-4000-8000-000000000009',
      roles: ['IPAM.NetAdmin'],
    });
    expect(result).toEqual({ status: 'error', code: 'tenant_mismatch' });
    expect(await userByEmail('foreign@example.test')).toBeUndefined();
  });

  it('manipuliertes oder fremdes State-Cookie wird abgewiesen', async () => {
    const first = await entraService.startLogin({});
    const second = await entraService.startLogin({});
    const params = await loginAtMock(first.redirectUrl, {
      oid: 'oid-state',
      email: 'state@example.test',
      roles: ['IPAM.NetAdmin'],
    });
    expect(await entraService.handleCallback(params, `${first.stateCookie}x`, meta)).toEqual({
      status: 'error',
      code: 'invalid_state',
    });
    expect(await entraService.handleCallback(params, undefined, meta)).toEqual({
      status: 'error',
      code: 'invalid_state',
    });
    // Gültiges Cookie eines anderen Flows: state/nonce/PKCE passen nicht.
    expect(await entraService.handleCallback(params, second.stateCookie, meta)).toEqual({
      status: 'error',
      code: 'oidc_failed',
    });
    expect(await userByEmail('state@example.test')).toBeUndefined();
  });

  it('falsche Audience wird abgewiesen', async () => {
    const result = await entraLogin({
      oid: 'oid-aud',
      email: 'aud@example.test',
      aud: 'andere-app',
      roles: ['IPAM.NetAdmin'],
    });
    expect(result).toEqual({ status: 'error', code: 'oidc_failed' });
  });

  it('Fehler vom IdP (access_denied)', async () => {
    const { stateCookie } = await entraService.startLogin({});
    expect(
      await entraService.handleCallback(
        new URLSearchParams('error=access_denied&state=x'),
        stateCookie,
        meta,
      ),
    ).toEqual({ status: 'error', code: 'access_denied' });
  });

  it('Verknüpfen aus eingeloggter Session; belegte Identität ⇒ link_identity_in_use', async () => {
    const me = await createUser({ email: 'me@example.test', passwordHash: '$argon2id$x' });
    await assignRole(me.id, 'operator');
    const actor = staffActor('operator', { userId: me.id, displayName: 'Me' });
    vi.mocked(currentSession).mockResolvedValue({
      userId: me.id,
      sessionId: 77,
      authMethod: 'password',
      actor,
    });
    const ok = await entraLogin(
      { oid: 'oid-me', email: 'irgendwas@example.test' },
      { linkUserId: me.id },
    );
    expect(ok).toEqual({ status: 'ok', redirectTo: '/account/security?linked=1' });
    expect(sessionService.create).not.toHaveBeenCalled();
    const [identity] = await getDb()
      .select()
      .from(userIdentities)
      .where(and(eq(userIdentities.userId, me.id), eq(userIdentities.subject, 'oid-me')));
    expect(identity).toBeDefined();

    // Zweite Entra-Identität für dasselbe Konto
    expect(
      await entraLogin({ oid: 'oid-me-2', email: 'x@example.test' }, { linkUserId: me.id }),
    ).toEqual({ status: 'error', code: 'link_already_linked' });
    // Identität eines anderen Kontos
    expect(
      await entraLogin({ oid: 'oid-jit-1', email: 'x@example.test' }, { linkUserId: me.id }),
    ).toEqual({ status: 'error', code: 'link_identity_in_use' });
    const other = await createUser({ email: 'other@example.test', passwordHash: '$argon2id$x' });
    vi.mocked(currentSession).mockResolvedValue({
      userId: other.id,
      sessionId: 78,
      authMethod: 'password',
      actor: staffActor('operator', { userId: other.id }),
    });
    expect(
      await entraLogin({ oid: 'oid-me', email: 'x@example.test' }, { linkUserId: other.id }),
    ).toEqual({ status: 'error', code: 'link_identity_in_use' });

    // Session gehört nicht zum Verknüpfungs-Start
    expect(
      await entraLogin({ oid: 'oid-new', email: 'x@example.test' }, { linkUserId: me.id }),
    ).toEqual({ status: 'error', code: 'link_session_mismatch' });
  });

  it('Lösen nur mit lokalem Passwort und Step-up; entfernt Entra-Rollen', async () => {
    const me = await userByEmail('me@example.test');
    await assignRole(me!.id, 'netadmin', {}, 'entra_app_role');
    await expect(
      entraService.unlinkIdentity(
        staffActor('operator', { userId: me!.id, reauthAt: null }),
        'entra',
      ),
    ).rejects.toMatchObject({ code: 'reauth_required' });
    await entraService.unlinkIdentity(staffActor('operator', { userId: me!.id }), 'entra');
    expect((await rolesOf(me!.id)).map((r) => r.role)).toEqual(['operator']);
    expect(sessionService.revokeAllForUser).toHaveBeenCalledWith(me!.id, expect.anything());
    expect((await auditActions('auth.identity.unlinked')).at(-1)).toMatchObject({
      entityId: me!.id,
    });

    // JIT-Konto ohne Passwort kann seine einzige Anmeldemethode nicht lösen.
    const jit = await userByEmail('neu.admin@example.test');
    await expect(
      entraService.unlinkIdentity(staffActor('readonly', { userId: jit!.id }), 'entra'),
    ).rejects.toMatchObject({ code: 'conflict' });
  });

  it('Step-up per Entra: frisches auth_time markiert die Session', async () => {
    const owner = await userByEmail('pending@example.test');
    vi.mocked(currentSession).mockResolvedValue({
      userId: owner!.id,
      sessionId: 91,
      authMethod: 'entra',
      actor: staffActor('operator', { userId: owner!.id }),
    });
    const now = Math.floor(Date.now() / 1000);
    expect(
      await entraLogin(
        { oid: 'oid-pending', email: 'pending@example.test', auth_time: now },
        { reauth: true, returnTo: '/admin/system/updates' },
      ),
    ).toEqual({ status: 'ok', redirectTo: '/admin/system/updates' });
    expect(sessionService.markReauthenticated).toHaveBeenCalledWith(91);

    vi.mocked(sessionService.markReauthenticated).mockClear();
    expect(
      await entraLogin(
        { oid: 'oid-pending', email: 'pending@example.test', auth_time: now - 3600 },
        { reauth: true },
      ),
    ).toEqual({ status: 'error', code: 'reauth_stale' });
    // Andere Identität als die des Session-Inhabers
    expect(
      await entraLogin(
        { oid: 'oid-group', email: 'group@example.test', auth_time: now },
        { reauth: true },
      ),
    ).toEqual({ status: 'error', code: 'reauth_identity_mismatch' });
    expect(sessionService.markReauthenticated).not.toHaveBeenCalled();
  });
});

describe.skipIf(!reachable)('Rollen-Mappings', () => {
  it('Kombination nach isValidRoleScope, Duplikate, Rechte, Löschen', async () => {
    const site = await createSite();
    await expect(
      entraService.createMapping(superadmin, {
        claimType: 'app_role',
        claimValue: 'IPAM.Super',
        role: 'superadmin',
        scope: { type: 'site', siteId: site.id },
      }),
    ).rejects.toMatchObject({ code: 'invalid_role_scope' });
    await expect(
      entraService.createMapping(superadmin, {
        claimType: 'app_role',
        claimValue: 'IPAM.Kunde',
        role: 'customer_user',
        scope: { type: 'global' },
      }),
    ).rejects.toMatchObject({ code: 'invalid_role_scope' });
    await expect(
      entraService.createMapping(superadmin, {
        claimType: 'app_role',
        claimValue: 'IPAM.X',
        role: 'operator',
        scope: { type: 'site', siteId: 999_999 },
      }),
    ).rejects.toMatchObject({ code: 'not_found' });

    const created = await entraService.createMapping(superadmin, {
      claimType: 'app_role',
      claimValue: 'IPAM.Operator',
      role: 'operator',
      scope: { type: 'site', siteId: site.id },
    });
    expect(created).toMatchObject({ role: 'operator', scopeLabel: site.code });
    await expect(
      entraService.createMapping(superadmin, {
        claimType: 'app_role',
        claimValue: 'IPAM.Operator',
        role: 'operator',
        scope: { type: 'site', siteId: site.id },
      }),
    ).rejects.toMatchObject({ code: 'duplicate' });

    for (const actor of [
      staffActor('netadmin'),
      staffActor('operator'),
      customerActor('customer_admin', 1),
    ]) {
      await expect(entraService.listMappings(actor)).rejects.toMatchObject({ code: 'forbidden' });
    }

    expect((await entraService.listMappings(superadmin)).map((m) => m.id)).toContain(created.id);
    await entraService.deleteMapping(superadmin, created.id);
    await expect(entraService.deleteMapping(superadmin, created.id)).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('Aktivieren ohne lokalen Superadmin ist nicht möglich (Notfallzugang)', async () => {
    await getDb().update(users).set({ status: 'disabled' }).where(eq(users.id, localAdminId));
    await expect(configure()).rejects.toMatchObject({ code: 'last_superadmin' });
    // Abschalten geht immer.
    await expect(configure({}, false)).resolves.toMatchObject({ enabled: false });
    await getDb().update(users).set({ status: 'active' }).where(eq(users.id, localAdminId));
  });
});
