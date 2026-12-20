/**
 * Demodaten (`pnpm db:seed:demo`): vollständig, idempotent und für jede Rolle anmeldbar.
 * Die E2E-Suite (tests/e2e) baut auf genau diesem Bestand auf – Namen und Adressen, die hier
 * geprüft werden, sind damit Teil des Vertrags mit docs/DEMO.md.
 */
import { and, eq, isNull } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { passwordService } from '@/server/auth/password-service';
import { grantsFromRows } from '@/server/authz/actor';
import type { Actor, CustomerActor, StaffActor } from '@/server/authz/types';
import { networkCustomerDtoSchema } from '@/server/contracts/networks';
import { getDb } from '@/server/db/client';
import { auditLog, ipAddresses, prefixes, users } from '@/server/db/schema';
import { listRoleGrants } from '@/server/repo/role-assignment-repo';
import {
  addressService,
  networkService,
  prefixService,
  siteService,
  vpnService,
} from '@/server/services';
import { DEMO_PASSWORD_DEFAULT, DEMO_USERS, seedDemo } from '../../../scripts/lib/demo-seed';

async function actorFor(email: string): Promise<Actor> {
  const [user] = await getDb()
    .select()
    .from(users)
    .where(and(eq(users.email, email), isNull(users.deletedAt)));
  if (!user) throw new Error(`Konto ${email} fehlt`);
  const grants = grantsFromRows(user.type, await listRoleGrants(user.id));
  const base = {
    userId: user.id,
    displayName: user.displayName,
    grants,
    authMethod: 'password' as const,
    mfa: false,
    reauthAt: new Date(),
    tokenScopes: null,
    readOnlyToken: false,
    requestId: 'demo-seed-test',
    ip: null,
  };
  return user.type === 'customer'
    ? { ...base, type: 'customer', customerId: user.customerId! }
    : { ...base, type: 'staff', customerId: null };
}

async function staffFor(email: string): Promise<StaffActor> {
  const actor = await actorFor(email);
  if (actor.type !== 'staff') throw new Error(`${email} ist kein Betreiber-Konto`);
  return actor;
}

async function customerFor(email: string): Promise<CustomerActor> {
  const actor = await actorFor(email);
  if (actor.type !== 'customer') throw new Error(`${email} ist kein Kundenkonto`);
  return actor;
}

const counts = async () => ({
  prefixes: (await getDb().select({ id: prefixes.id }).from(prefixes)).length,
  addresses: (await getDb().select({ id: ipAddresses.id }).from(ipAddresses)).length,
  users: (await getDb().select({ id: users.id }).from(users)).length,
  audit: (await getDb().select({ id: auditLog.id }).from(auditLog)).length,
});

describe('Demodaten', () => {
  it('legt den Bestand an und ändert beim zweiten Lauf nichts', async () => {
    const created = await seedDemo();
    expect(created).toBeGreaterThan(80);
    const before = await counts();

    expect(await seedDemo()).toBe(0);
    expect(await counts()).toEqual(before);
  });

  it('enthält je Rolle ein lokales, aktives Konto mit dem dokumentierten Passwort', async () => {
    const roles = new Set(DEMO_USERS.map((u) => u.role));
    expect(roles).toEqual(
      new Set([
        'superadmin',
        'netadmin',
        'operator',
        'readonly',
        'customer_admin',
        'customer_user',
      ]),
    );
    for (const demo of DEMO_USERS) {
      const [user] = await getDb().select().from(users).where(eq(users.email, demo.email));
      expect(user, demo.email).toBeDefined();
      expect(user!.status).toBe('active');
      expect(user!.mustChangePassword).toBe(false);
      expect(await passwordService.verify(user!.passwordHash, DEMO_PASSWORD_DEFAULT)).toBe(true);
      // Das dokumentierte Passwort erfüllt die Passwortregeln des Kontos.
      expect(
        await passwordService.checkPolicy(DEMO_PASSWORD_DEFAULT, {
          email: user!.email,
          displayName: user!.displayName,
        }),
        demo.email,
      ).toEqual([]);
      const actor = await actorFor(demo.email);
      expect(actor.grants.map((g) => g.role)).toEqual([demo.role]);
      expect(actor.type).toBe(demo.customer ? 'customer' : 'staff');
    }
  });

  it('hat Standorte, IPv4/IPv6-Netze mit mehreren Gateways, DHCP-Bereiche und VPN-Tunnel', async () => {
    const admin = await staffFor('superadmin@demo.example.test');
    expect((await siteService.listAll(admin)).map((s) => s.code).sort()).toEqual([
      'BER1',
      'FRA1',
      'MUC1',
    ]);

    const all = (await prefixService.list(admin, { limit: 500 })).items;
    const byCidr = new Map(all.map((p) => [p.cidr, p]));
    expect(all.filter((p) => p.family === 6 && p.kind === 'network').length).toBeGreaterThan(1);

    const nordwind = await networkService.get(admin, byCidr.get('10.10.10.0/24')!.id);
    expect(nordwind.gateways.map((g) => g.role).sort()).toEqual([
      'fhrp_member',
      'fhrp_member',
      'primary',
      'vrrp_vip',
    ]);
    expect(nordwind.dhcpRanges).toHaveLength(1);
    expect(nordwind.prefix.customer?.label).toContain('Nordwind');

    const tunnels = (await vpnService.listTunnels(admin, { limit: 50 })).items;
    expect(tunnels).toHaveLength(2);
    for (const tunnel of tunnels) {
      expect(tunnel.transferPrefix?.cidr).toMatch(/^10\.255\.0\.\d+\/30$/);
      expect(tunnel.endpoints.a.tunnelIp).not.toBeNull();
    }
    expect(await vpnService.listConflicts(admin)).toEqual([]);
  });

  it('trennt die Kunden: eigenes Netz, Einzel-IPs im geteilten Netz, nichts vom anderen', async () => {
    const admin = await staffFor('superadmin@demo.example.test');
    const byCidr = new Map(
      (await prefixService.list(admin, { limit: 500 })).items.map((p) => [p.cidr, p]),
    );
    const nordwind = await customerFor('user@nordwind.example.test');
    const alpenblick = await customerFor('admin@alpenblick.example.test');

    const visible = (await prefixService.list(nordwind, { limit: 500 })).items.map((p) => p.cidr);
    expect(visible).toEqual(
      expect.arrayContaining(['10.10.10.0/24', '198.51.100.0/28', '2001:db8:10:10::/64']),
    );
    expect(visible).not.toContain('10.20.10.0/24');

    const sharedId = byCidr.get('10.10.20.0/24')!.id;
    const shared = await networkService.get(nordwind, sharedId);
    expect(shared.shared).toBe(true);
    expect(() => networkCustomerDtoSchema.strict().parse(shared)).not.toThrow();
    const ownInShared = (await addressService.listInNetwork(nordwind, sharedId, { limit: 500 }))
      .items;
    expect(ownInShared.map((a) => a.address).sort()).toEqual(
      expect.arrayContaining(['10.10.20.10', '10.10.20.11']),
    );
    expect(ownInShared.map((a) => a.address)).not.toContain('10.10.20.20');
    expect(ownInShared.map((a) => a.address)).not.toContain('10.10.20.30');

    await expect(
      networkService.get(alpenblick, byCidr.get('10.10.10.0/24')!.id),
    ).rejects.toMatchObject({ status: 404 });
  });
});
