/**
 * `loadActor()` (AP-02): Rollen aus `role_assignments` – nur Grants, die zum Benutzertyp passen,
 * gelöschte Standorte/Kunden ausgefiltert. Dazu die Sichtbarkeitsfilter gegen echte Daten
 * (Mandantentrennung) und die Ablehnung erschlichener `Visibility`-Objekte.
 */
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadActor } from '@/server/authz/actor';
import { can, listPermissions } from '@/server/authz/can';
import { type Visibility, systemVisibility, visibilityFor } from '@/server/authz/visibility';
import type { AuthContext } from '@/server/contracts/auth';
import { getDb } from '@/server/db/client';
import { customers, ipAddresses, prefixes, sites, users, vlans } from '@/server/db/schema';
import { UnauthenticatedError } from '@/server/errors';
import { findAddress, findCustomer, findPrefix, findSite, readDb } from '@/server/repo/base';
import { listRoleGrants } from '@/server/repo/role-assignment-repo';
import {
  addressVisibility,
  customerVisibility,
  prefixVisibility,
  siteVisibility,
  vlanVisibility,
} from '@/server/repo/visibility-filters';
import {
  type TenantFixture,
  actorWithGrants,
  assignRole,
  asApiToken,
  createCustomer,
  createSite,
  createTenantFixture,
  createUser,
  customerActor,
  staffActor,
} from '@tests/factories';
import { scopeActors } from '@tests/matrix';

describe('loadActor: Rollen aus role_assignments', () => {
  /** Auth-Kontext, wie ihn `getAuthContext()` (AP-B1) für eine Session liefert. */
  const contextFor = async (userId: number): Promise<AuthContext> => {
    const [user] = await getDb().select().from(users).where(eq(users.id, userId));
    return {
      userId,
      userType: user!.type,
      customerId: user!.customerId,
      displayName: user!.displayName,
      locale: 'de',
      authMethod: 'password',
      sessionId: 1,
      mfa: false,
      reauthAt: new Date(),
      tokenScopes: null,
      readOnlyToken: false,
      requestId: 'test-request',
      ip: '203.0.113.5',
    };
  };

  it('Betreiber mit globalen und Standort-Rollen', async () => {
    const site = await createSite();
    const user = await createUser({ displayName: 'Netz Admin' });
    await assignRole(user.id, 'readonly');
    await assignRole(user.id, 'netadmin', { siteId: site.id }, 'entra_app_role');
    const actor = await loadActor(await contextFor(user.id));

    expect(actor).toMatchObject({
      type: 'staff',
      customerId: null,
      userId: user.id,
      displayName: 'Netz Admin',
    });
    expect(actor.grants).toEqual([
      { role: 'readonly', scope: { type: 'global' }, source: 'manual' },
      { role: 'netadmin', scope: { type: 'site', siteId: site.id }, source: 'entra_app_role' },
    ]);
    expect(can(actor, 'prefix.write', { siteId: site.id })).toBe(true);
    expect(can(actor, 'prefix.write', { siteId: site.id + 1000 })).toBe(false);
    expect(visibilityFor(actor).kind).toBe('all');
  });

  it('Kundenbenutzer und Reseller: nur Kunden-Scopes', async () => {
    const home = await createCustomer();
    const second = await createCustomer();
    const user = await createUser({ customerId: home.id });
    await assignRole(user.id, 'customer_admin', { customerId: home.id });
    await assignRole(user.id, 'readonly', { customerId: second.id });
    const actor = await loadActor(await contextFor(user.id));

    expect(actor).toMatchObject({ type: 'customer', customerId: home.id });
    expect(visibilityFor(actor)).toMatchObject({
      kind: 'customers',
      customerIds: [home.id, second.id],
    });
    expect(can(actor, 'customer_user.manage', { customerId: home.id })).toBe(true);
    expect(can(actor, 'customer_user.manage', { customerId: second.id })).toBe(false);
    expect(can(actor, 'address.read', { customerId: second.id })).toBe(true);
  });

  it('Rollen, die nicht zum Benutzertyp passen, werden verworfen', async () => {
    const customer = await createCustomer();
    const site = await createSite();
    // Kundenkonto, an dem (fälschlich) Betreiberrollen hängen.
    const customerUser = await createUser({ customerId: customer.id });
    await assignRole(customerUser.id, 'superadmin');
    await assignRole(customerUser.id, 'readonly');
    await assignRole(customerUser.id, 'netadmin', { siteId: site.id });
    await assignRole(customerUser.id, 'customer_user', { customerId: customer.id });
    const customerActor = await loadActor(await contextFor(customerUser.id));
    expect(customerActor.grants).toEqual([
      {
        role: 'customer_user',
        scope: { type: 'customer', customerId: customer.id },
        source: 'manual',
      },
    ]);
    expect(can(customerActor, 'user.manage')).toBe(false);
    expect(can(customerActor, 'site.read')).toBe(false);
    expect(visibilityFor(customerActor).kind).toBe('customers');

    // Betreiber-Konto, an dem (fälschlich) Kundenrollen hängen.
    const staffUser = await createUser();
    await assignRole(staffUser.id, 'customer_admin', { customerId: customer.id });
    await assignRole(staffUser.id, 'readonly', { customerId: customer.id });
    const staffActor = await loadActor(await contextFor(staffUser.id));
    expect(staffActor.grants).toEqual([]);
    expect(visibilityFor(staffActor).kind).toBe('none');
  });

  it('Rollen an gelöschten Standorten und Kunden zählen nicht', async () => {
    const liveSite = await createSite();
    const deletedSite = await createSite();
    const staffUser = await createUser();
    await assignRole(staffUser.id, 'operator', { siteId: liveSite.id });
    await assignRole(staffUser.id, 'netadmin', { siteId: deletedSite.id });
    await getDb().update(sites).set({ deletedAt: new Date() }).where(eq(sites.id, deletedSite.id));

    const staffActor = await loadActor(await contextFor(staffUser.id));
    expect(staffActor.grants).toEqual([
      { role: 'operator', scope: { type: 'site', siteId: liveSite.id }, source: 'manual' },
    ]);
    expect(visibilityFor(staffActor)).toMatchObject({ kind: 'sites', siteIds: [liveSite.id] });

    const home = await createCustomer();
    const gone = await createCustomer();
    const reseller = await createUser({ customerId: home.id });
    await assignRole(reseller.id, 'customer_user', { customerId: home.id });
    await assignRole(reseller.id, 'customer_user', { customerId: gone.id });
    await getDb().update(customers).set({ deletedAt: new Date() }).where(eq(customers.id, gone.id));
    const resellerActor = await loadActor(await contextFor(reseller.id));
    expect(visibilityFor(resellerActor)).toMatchObject({
      kind: 'customers',
      customerIds: [home.id],
    });
    expect(can(resellerActor, 'address.write', { customerId: gone.id })).toBe(false);
  });

  it('ohne Rollen: angemeldet, darf und sieht aber nichts', async () => {
    const user = await createUser();
    const actor = await loadActor(await contextFor(user.id));
    expect(actor.grants).toEqual([]);
    expect(visibilityFor(actor).kind).toBe('none');
    expect(can(actor, 'prefix.read')).toBe(false);
  });

  it('Rollenänderungen wirken beim nächsten Request (kein Zwischenspeicher über Requests)', async () => {
    const user = await createUser();
    const context = await contextFor(user.id);
    expect(can(await loadActor(context), 'prefix.write')).toBe(false);
    await assignRole(user.id, 'netadmin');
    expect(can(await loadActor(context), 'prefix.write')).toBe(true);
  });
});

describe('listRoleGrants', () => {
  it('liefert alle Zuweisungen samt Zustand des Scope-Objekts – ungefiltert', async () => {
    const site = await createSite();
    const customer = await createCustomer();
    const user = await createUser();
    await assignRole(user.id, 'netadmin', { siteId: site.id });
    await assignRole(user.id, 'readonly', { customerId: customer.id }, 'entra_group');
    await getDb().update(sites).set({ deletedAt: new Date() }).where(eq(sites.id, site.id));

    expect(await listRoleGrants(user.id)).toEqual([
      {
        role: 'netadmin',
        scopeType: 'site',
        siteId: site.id,
        customerId: null,
        source: 'manual',
        siteDeleted: true,
        customerDeleted: false,
      },
      {
        role: 'readonly',
        scopeType: 'customer',
        siteId: null,
        customerId: customer.id,
        source: 'entra_group',
        siteDeleted: false,
        customerDeleted: false,
      },
    ]);
    expect(await listRoleGrants(999_999)).toEqual([]);
  });
});

describe('Dev-Grants', () => {
  it('werden ohne aktive Dev-Attrappe abgelehnt', async () => {
    const user = await createUser();
    const forged: AuthContext = {
      userId: user.id,
      userType: 'staff',
      customerId: null,
      displayName: 'Gefälscht',
      locale: 'de',
      authMethod: 'password',
      sessionId: null,
      mfa: true,
      reauthAt: new Date(),
      tokenScopes: null,
      readOnlyToken: false,
      requestId: 'r',
      ip: null,
      devGrants: [{ role: 'superadmin', scope: { type: 'global' }, source: 'manual' }],
    };
    await expect(loadActor(forged)).rejects.toBeInstanceOf(UnauthenticatedError);
  });
});

// --- Sichtbarkeitsfilter gegen echte Daten ----------------------------------------------

describe('Sichtbarkeitsfilter (Mandantentrennung)', () => {
  let f: TenantFixture;
  let actors: ReturnType<typeof scopeActors>;

  beforeAll(async () => {
    f = await createTenantFixture();
    actors = scopeActors({
      siteId: f.siteA.id,
      otherSiteId: f.siteB.id,
      customerId: f.customerA.id,
      otherCustomerId: f.customerB.id,
    });
  });

  const fixturePrefixIds = () =>
    [
      f.root4,
      f.root6,
      f.siteAContainer,
      f.siteBContainer,
      f.netA,
      f.netB,
      f.netShared,
      f.netSiteB,
      f.netA6,
    ].map((p) => p.id);

  const visible = async (visibility: Visibility) => {
    const db = getDb();
    const ids = fixturePrefixIds();
    const prefixRows = await db
      .select({ id: prefixes.id, cidr: prefixes.cidr })
      .from(prefixes)
      .where(and(eq(prefixes.live, 1), prefixVisibility(visibility)));
    const addressRows = await db
      .select({ text: ipAddresses.addressText, prefixId: ipAddresses.prefixId })
      .from(ipAddresses)
      .innerJoin(prefixes, eq(prefixes.id, ipAddresses.prefixId))
      .where(addressVisibility(visibility));
    const siteRows = await db
      .select({ id: sites.id })
      .from(sites)
      .where(siteVisibility(visibility));
    const vlanRows = await db
      .select({ id: vlans.id })
      .from(vlans)
      .where(vlanVisibility(visibility));
    const customerRows = await db
      .select({ id: customers.id })
      .from(customers)
      .where(customerVisibility(visibility));
    return {
      prefixes: prefixRows
        .filter((r) => ids.includes(r.id))
        .map((r) => r.cidr)
        .sort(),
      addresses: addressRows
        .filter((r) => ids.includes(r.prefixId))
        .map((r) => r.text)
        .sort(),
      sites: siteRows
        .map((r) => r.id)
        .filter((id) => [f.siteA.id, f.siteB.id].includes(id))
        .sort(),
      vlans: vlanRows.map((r) => r.id).filter((id) => id === f.vlanA.id),
      customers: customerRows
        .map((r) => r.id)
        .filter((id) => [f.customerA.id, f.customerB.id].includes(id))
        .sort(),
    };
  };

  it('Betreiber mit globalem Scope und Systemkontext sehen alles', async () => {
    for (const visibility of [visibilityFor(actors.staffReadonly), systemVisibility('Test')]) {
      const seen = await visible(visibility);
      expect(seen.prefixes).toHaveLength(9);
      expect(seen.addresses).toHaveLength(8);
      expect(seen.sites).toEqual([f.siteA.id, f.siteB.id].sort());
      expect(seen.vlans).toEqual([f.vlanA.id]);
      expect(seen.customers).toEqual([f.customerA.id, f.customerB.id].sort());
    }
  });

  it('Kunde A sieht eigene Netze, das geteilte Netz und dort nur die eigene Adresse', async () => {
    const seen = await visible(visibilityFor(actors.customerUser));
    expect(seen.prefixes).toEqual(['10.1.1.0/24', '10.1.3.0/24', '2001:db8:1::/64'].sort());
    expect(seen.addresses).toEqual(['10.1.1.1', '10.1.1.10', '10.1.3.10'].sort());
    // Standorte und VLANs sind für Kunden nie eigene Objekte; Kunden nur der eigene Mandant.
    expect(seen.sites).toEqual([]);
    expect(seen.vlans).toEqual([]);
    expect(seen.customers).toEqual([f.customerA.id]);
  });

  it('Kunde B sieht nichts von Kunde A – und umgekehrt', async () => {
    const a = await visible(visibilityFor(actors.customerAdmin));
    const b = await visible(visibilityFor(actors.otherCustomerAdmin));
    expect(b.prefixes).toEqual(['10.1.2.0/24', '10.1.3.0/24']);
    expect(b.addresses).toEqual(['10.1.2.1', '10.1.2.10', '10.1.3.20'].sort());
    expect(b.customers).toEqual([f.customerB.id]);
    // Einzige Überschneidung ist das geteilte Netz – dort aber keine gemeinsamen Adressen.
    expect(a.prefixes.filter((cidr) => b.prefixes.includes(cidr))).toEqual(['10.1.3.0/24']);
    expect(a.addresses.filter((ip) => b.addresses.includes(ip))).toEqual([]);
    // Interne Adressen des geteilten Netzes sieht keiner von beiden.
    expect([...a.addresses, ...b.addresses]).not.toContain('10.1.3.30');
    expect([...a.addresses, ...b.addresses]).not.toContain('10.1.3.1');
  });

  it('Reseller sieht genau die Vereinigung seiner Kunden', async () => {
    const seen = await visible(visibilityFor(actors.reseller));
    expect(seen.prefixes).toEqual(
      ['10.1.1.0/24', '10.1.2.0/24', '10.1.3.0/24', '2001:db8:1::/64'].sort(),
    );
    expect(seen.customers).toEqual([f.customerA.id, f.customerB.id].sort());
    expect(seen.addresses).not.toContain('10.1.3.30');
  });

  it('Standort-Scope: eigener Standort plus standortlose Container', async () => {
    const seen = await visible(visibilityFor(actors.siteOperator));
    expect(seen.prefixes).toEqual(
      [
        '10.0.0.0/8',
        '10.1.0.0/16',
        '10.1.1.0/24',
        '10.1.2.0/24',
        '10.1.3.0/24',
        '2001:db8::/32',
        '2001:db8:1::/64',
      ].sort(),
    );
    expect(seen.prefixes).not.toContain('10.2.0.0/16');
    expect(seen.prefixes).not.toContain('10.2.1.0/24');
    expect(seen.sites).toEqual([f.siteA.id]);
    expect(seen.vlans).toEqual([f.vlanA.id]);
    // Kunden sind standortlos und für Betreiber lesbar.
    expect(seen.customers).toEqual([f.customerA.id, f.customerB.id].sort());

    const other = await visible(visibilityFor(actors.otherSiteNetadmin));
    expect(other.prefixes).toEqual(
      ['10.0.0.0/8', '10.2.0.0/16', '10.2.1.0/24', '2001:db8::/32'].sort(),
    );
    expect(other.vlans).toEqual([]);
  });

  it('ohne wirksame Grants: nichts', async () => {
    const empty = { prefixes: [], addresses: [], sites: [], vlans: [], customers: [] };
    expect(await visible(visibilityFor({ ...staffActor('superadmin'), grants: [] }))).toEqual(
      empty,
    );
    // Kundenkonto mit (fälschlich) globaler Betreiberrolle.
    const forged = actorWithGrants(
      'customer',
      [{ role: 'superadmin', scope: { type: 'global' }, source: 'manual' }],
      { customerId: f.customerA.id },
    );
    expect(await visible(visibilityFor(forged))).toEqual(empty);
  });

  it('API-Token: gleiche Sicht wie der Benutzer, Rechte als Schnittmenge', async () => {
    const token = asApiToken(customerActor('customer_admin', f.customerA.id), {
      scopes: ['prefix.read'],
    });
    expect((await visible(visibilityFor(token))).prefixes).toEqual(
      ['10.1.1.0/24', '10.1.3.0/24', '2001:db8:1::/64'].sort(),
    );
    expect(listPermissions(token)).toEqual(['prefix.read']);
  });

  it('Lesefunktionen der Repo-Grundlage: fremde Objekte sind „nicht vorhanden“ (⇒ 404)', async () => {
    const b = visibilityFor(actors.otherCustomerUser);
    expect(await findPrefix(readDb(), b, f.netA.id)).toBeNull();
    expect(await findPrefix(readDb(), b, f.netA6.id)).toBeNull();
    expect(await findPrefix(readDb(), b, f.root4.id)).toBeNull();
    expect(await findAddress(readDb(), b, f.addressA.id)).toBeNull();
    expect(await findAddress(readDb(), b, f.sharedA.id)).toBeNull();
    expect(await findAddress(readDb(), b, f.sharedInternal.id)).toBeNull();
    expect(await findCustomer(readDb(), b, f.customerA.id)).toBeNull();
    expect(await findSite(readDb(), b, f.siteA.id)).toBeNull();
    // Eigene Objekte sind sichtbar.
    expect((await findPrefix(readDb(), b, f.netB.id))?.cidr).toBe('10.1.2.0/24');
    expect((await findAddress(readDb(), b, f.sharedB.id))?.address.addressText).toBe('10.1.3.20');
    expect((await findCustomer(readDb(), b, f.customerB.id))?.id).toBe(f.customerB.id);
  });

  it('erschlichene Visibility-Objekte werden vom Repo-Layer abgelehnt', async () => {
    const forged = [
      { kind: 'all' },
      { kind: 'customers', customerIds: [f.customerA.id] },
      { ...visibilityFor(actors.staffReadonly) },
      undefined,
      null,
    ] as unknown as Visibility[];
    for (const visibility of forged) {
      for (const filter of [
        prefixVisibility,
        addressVisibility,
        siteVisibility,
        vlanVisibility,
        customerVisibility,
      ]) {
        expect(() => filter(visibility)).toThrow(/Ungültiges Visibility-Objekt/);
      }
      await expect(findPrefix(readDb(), visibility, f.netA.id)).rejects.toThrow(
        /Ungültiges Visibility-Objekt/,
      );
      await expect(findCustomer(readDb(), visibility, f.customerA.id)).rejects.toThrow();
    }
  });

  it('Rechteprüfung am geladenen Objekt folgt derselben Trennung', () => {
    const own = { siteId: f.netA.siteId, customerId: f.netA.effectiveCustomerId };
    const foreign = { siteId: f.netB.siteId, customerId: f.netB.effectiveCustomerId };
    expect(can(actors.customerUser, 'address.write', own)).toBe(true);
    expect(can(actors.customerUser, 'address.write', foreign)).toBe(false);
    expect(can(actors.siteOperator, 'address.write', own)).toBe(true);
    expect(can(actors.otherSiteNetadmin, 'network.edit', own)).toBe(false);
  });
});
