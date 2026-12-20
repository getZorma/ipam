/**
 * Eigener Seed der E2E-Tests (AP-17). Konten entstehen per SQL (bekanntes Passwort), alles
 * Fachliche über die REST-API als Superadmin – also über dieselben Services, Prüfungen und
 * Audit-Einträge wie im Betrieb.
 *
 *   Standorte   FRA1 Frankfurt 1 · BER1 Berlin 1
 *   Kunden      K-1001 Alpha GmbH · K-1002 Beta AG
 *   10.20.0.0/16            Container „Bestand“ (FRA1)
 *   ├─ 10.20.1.0/24         Alpha Bestand   → Kunde Alpha   Gateway .1, Adressen .10 .11
 *   ├─ 10.20.2.0/24         Beta Bestand    → Kunde Beta    Gateway .1, Adresse .10
 *   └─ 10.20.3.0/24         Intern (kein Kunde)             Gateway .1, Adresse .10
 *   10.250.0.0/24           Container für VPN-Transfernetze + Pool „Transfer Standard“
 *
 * Die Kernabläufe legen ihre eigenen Objekte über die Oberfläche an (10.30.0.0/16 …).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { request as playwrightRequest } from '@playwright/test';
import { connect, deleteSeedSessions, insertSession, insertUser, resetData } from './db';
import { BASE_URL, EXTRA_USERS, type TestUser, USERS, WORLD_FILE } from './env';

export interface World {
  sites: { fra: number; ber: number };
  customers: { alpha: number; beta: number };
  vlanAlpha: number;
  container: number;
  networks: { alpha: number; beta: number; internal: number };
  addresses: { alphaWeb: number; alphaDb: number; betaWeb: number; internal: number };
  gateways: { alpha: number };
  vpnPool: number;
  users: Record<string, number>;
}

const SESSION_COOKIES = ['ipam_session', '__Host-ipam_session'];

export async function seed(): Promise<World> {
  const conn = await connect();
  try {
    await resetData(conn);
    const superadminId = await insertUser(conn, USERS.superadmin, null);
    const token = await insertSession(conn, superadminId);

    const api = await playwrightRequest.newContext({
      baseURL: BASE_URL,
      extraHTTPHeaders: {
        origin: BASE_URL,
        cookie: SESSION_COOKIES.map((name) => `${name}=${token}`).join('; '),
      },
    });
    const post = async <T = { id: number }>(url: string, data: unknown, method = 'POST') => {
      const response = await api.fetch(url, { method, data });
      if (!response.ok()) {
        throw new Error(`Seed: ${method} ${url} → ${response.status()} ${await response.text()}`);
      }
      return (response.status() === 204 ? null : await response.json()) as T;
    };

    try {
      const fra = await post('/api/v1/sites', {
        code: 'FRA1',
        name: 'Frankfurt 1',
        city: 'Frankfurt',
      });
      const ber = await post('/api/v1/sites', { code: 'BER1', name: 'Berlin 1', city: 'Berlin' });
      const alpha = await post('/api/v1/customers', {
        customerNo: 'K-1001',
        name: 'Alpha GmbH',
        contactEmail: 'kontakt@alpha.example.test',
        internalNote: 'intern: Rahmenvertrag 4711',
      });
      const beta = await post('/api/v1/customers', { customerNo: 'K-1002', name: 'Beta AG' });
      const vlanAlpha = await post('/api/v1/vlans', {
        siteId: fra.id,
        vid: 110,
        name: 'Kunden Alpha',
      });

      const container = await post('/api/v1/prefixes', {
        cidr: '10.20.0.0/16',
        name: 'Bestand',
        siteId: fra.id,
      });
      const network = async (cidr: string, name: string, internalNote: string | null = null) => {
        const created = await post<{ prefix: { id: number } }>('/api/v1/networks', {
          cidr,
          name,
          siteId: fra.id,
          internalNote,
          reason: 'E2E-Seed',
          settings: {
            dnsDomain: 'example.test',
            dnsServers: ['10.20.0.53'],
            gateways: [
              { address: cidr.replace('.0/24', '.1'), role: 'primary', isDefaultRoute: true },
            ],
          },
        });
        return { id: created.prefix.id };
      };
      const netAlpha = await network('10.20.1.0/24', 'Alpha Bestand', 'intern: Altvertrag');
      const netBeta = await network('10.20.2.0/24', 'Beta Bestand');
      const netInternal = await network('10.20.3.0/24', 'Intern Management');

      const address = (networkId: number, ip: string, hostname: string, extra: object = {}) =>
        post(`/api/v1/networks/${networkId}/addresses`, { address: ip, hostname, ...extra });
      const alphaWeb = await address(netAlpha.id, '10.20.1.10', 'web.alpha.example.test', {
        description: 'Webserver',
        internalNote: 'intern: Rack 12',
      });
      const alphaDb = await address(netAlpha.id, '10.20.1.11', 'db.alpha.example.test');
      const betaWeb = await address(netBeta.id, '10.20.2.10', 'web.beta.example.test');
      const internal = await address(netInternal.id, '10.20.3.10', 'mgmt.intern.example.test');

      await post(`/api/v1/prefixes/${netAlpha.id}/assignment`, { customerId: alpha.id }, 'PUT');
      await post(`/api/v1/prefixes/${netBeta.id}/assignment`, { customerId: beta.id }, 'PUT');

      const gateways = await api.get(`/api/v1/networks/${netAlpha.id}`);
      const gatewayAlpha = ((await gateways.json()) as { gateways: { addressId: number }[] })
        .gateways[0]!.addressId;

      // Der Pool legt seinen Container selbst an; Tunnel erhalten daraus /31-Transfernetze.
      const pool = await post('/api/v1/vpn/pools', {
        name: 'Transfer Standard',
        cidr: '10.250.0.0/24',
        allocPrefixLen: 31,
        isDefault: true,
      });

      // Übrige Konten – Kundenkonten hängen an den eben angelegten Kunden.
      const customerIds: Record<string, number> = { 'K-1001': alpha.id, 'K-1002': beta.id };
      const users: Record<string, number> = { superadmin: superadminId };
      const others: [string, TestUser][] = [
        ...Object.entries(USERS).filter(([key]) => key !== 'superadmin'),
        ...Object.entries(EXTRA_USERS),
      ];
      for (const [key, user] of others) {
        users[key] = await insertUser(
          conn,
          user,
          user.customerNo ? customerIds[user.customerNo]! : null,
        );
      }

      const world: World = {
        sites: { fra: fra.id, ber: ber.id },
        customers: { alpha: alpha.id, beta: beta.id },
        vlanAlpha: vlanAlpha.id,
        container: container.id,
        networks: { alpha: netAlpha.id, beta: netBeta.id, internal: netInternal.id },
        addresses: {
          alphaWeb: alphaWeb.id,
          alphaDb: alphaDb.id,
          betaWeb: betaWeb.id,
          internal: internal.id,
        },
        gateways: { alpha: gatewayAlpha },
        vpnPool: pool.id,
        users,
      };
      mkdirSync(path.dirname(WORLD_FILE), { recursive: true });
      writeFileSync(WORLD_FILE, JSON.stringify(world, null, 2));
      return world;
    } finally {
      await api.dispose();
      await deleteSeedSessions(conn);
    }
  } finally {
    await conn.end();
  }
}

/** IDs der Seed-Objekte (von `global-setup.ts` geschrieben). */
export function loadWorld(): World {
  return JSON.parse(readFileSync(WORLD_FILE, 'utf8')) as World;
}
