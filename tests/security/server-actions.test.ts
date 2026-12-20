/**
 * Missbrauch von Server Actions (AP-17): Server Actions sind öffentliche POST-Endpunkte – wer
 * die Action-ID kennt, kann sie mit beliebigem Argument aufrufen, auch ohne die zugehörige Seite
 * je gesehen zu haben. Geprüft wird deshalb die Funktion selbst, nicht die Oberfläche:
 *
 *  - Jede Action der Betreiber-Oberfläche lehnt Kundenakteure in der Vorprüfung ab – auch mit
 *    einer gültigen Eingabe am EIGENEN Netz („Netz bearbeiten“ per direktem Aufruf).
 *  - Jede Action ohne Zielgruppe `staff` steht hier ausdrücklich in einer geprüften Liste;
 *    eine neue schlägt fehl, bis sie eingeordnet ist.
 *  - Portal-Actions wirken nur auf Objekte des eigenen Kunden (IDs aus dem Client zählen nicht).
 *  - Ohne Anmeldung, mit API-Token oder von fremder Herkunft ist keine Action ausführbar.
 */
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { sessionService } from '@/server/auth/session-service';
import type { ActionResult } from '@/server/contracts/problem';
import { type WrapperMeta, wrapperMeta } from '@/server/http/wrappers';
import {
  ANONYMOUS,
  type AnyAction,
  FOREIGN_ORIGIN,
  type Subject,
  action,
  actionCode,
  api,
  withBearer,
} from './support/harness';
import {
  type World,
  addressRow,
  createWorld,
  customerASubjects,
  findLeaks,
  prefixRow,
  snapshotForeignState,
  snapshotGateways,
} from './support/world';

vi.mock('next/headers', async () =>
  (await import('../integration/auth/support')).nextHeadersMock(),
);

const srcRoot = path.resolve(import.meta.dirname, '../../src');

/** Beginnt die Datei (nach Kommentaren) mit `'use server'`? */
function isUseServerFile(source: string): boolean {
  const withoutComments = source.replace(/^(?:\s+|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*/, '');
  return /^(['"])use server\1/.test(withoutComments);
}

const actionFiles = globSync('**/*.{ts,tsx}', { cwd: srcRoot })
  .map((file) => file.split(path.sep).join('/'))
  .filter((file) => !/\.test\.tsx?$/.test(file))
  .filter((file) => isUseServerFile(readFileSync(path.join(srcRoot, file), 'utf8')))
  .sort();

interface LoadedAction {
  /** `datei#export` */
  name: string;
  file: string;
  exportName: string;
  fn: AnyAction;
  meta: WrapperMeta;
}

const actions: LoadedAction[] = [];
const byName = (name: string): LoadedAction => {
  const found = actions.find((a) => a.name.endsWith(name));
  if (!found) throw new Error(`Action ${name} nicht gefunden`);
  return found;
};

/**
 * Actions, die Kundenakteure erreichen dürfen (Zielgruppe `customer` oder keine Zielgruppe).
 * Jede steht hier mit dem Grund – und hat unten einen Test, der fremde IDs ausschließt.
 */
const NON_STAFF_ACTIONS: Record<string, string> = {
  // Eigenes Konto: wirken nur auf den angemeldeten Benutzer.
  'account/security/actions.ts#changePasswordAction': 'eigenes Passwort',
  'account/security/actions.ts#requestEmailChangeAction': 'eigene E-Mail-Adresse',
  'account/security/actions.ts#beginTotpSetupAction': 'eigenes 2FA',
  'account/security/actions.ts#confirmTotpSetupAction': 'eigenes 2FA',
  'account/security/actions.ts#disableTotpAction': 'eigenes 2FA',
  'account/security/actions.ts#regenerateRecoveryCodesAction': 'eigene Recovery-Codes',
  'account/security/actions.ts#createApiTokenAction': 'eigenes API-Token',
  'account/security/actions.ts#revokeApiTokenAction': 'eigenes API-Token (ID geprüft)',
  'account/security/actions.ts#revokeSessionAction': 'eigene Session (ID geprüft)',
  'account/security/actions.ts#unlinkEntraAction': 'eigene Entra-Verknüpfung',
  'account/security/actions.ts#prepareEntraLinkAction': 'eigene Entra-Verknüpfung',
  'account/security/email/[token]/actions.ts#confirmEmailChangeAction': 'Token des eigenen Kontos',
  'layout/slots/reauth-actions.ts#reauthenticateAction': 'eigene Re-Authentifizierung',
  // Portal: Adressen und Benutzer des eigenen Kunden.
  'portal/_actions/address-actions.ts#updateAddressAction': 'Adresse (Kunden-Schema)',
  'portal/_actions/address-actions.ts#releaseAddressAction': 'Adresse',
  'portal/_actions/address-actions.ts#bulkAddressAction': 'Adressen (Kunden-Schema)',
  'portal/_actions/address-actions.ts#createAddressAction': 'Adresse (Kunden-Schema)',
  'portal/_actions/address-actions.ts#allocateAddressAction': 'Adresse (Kunden-Schema)',
  'portal/_actions/address-actions.ts#nextFreeAddressAction': 'Vorschau',
  'portal/_actions/address-actions.ts#addressHistoryAction': 'Verlauf einer eigenen Adresse',
  'portal/users/actions.ts#createPortalUserAction': 'Benutzer des eigenen Kunden',
  'portal/users/actions.ts#setPortalUserRoleAction': 'Benutzer des eigenen Kunden',
  'portal/users/actions.ts#setPortalUserStatusAction': 'Benutzer des eigenen Kunden',
};

/**
 * Einträge, die es noch nicht in jedem Stand gibt (Welle 3 läuft parallel): bereits geprüft und
 * eingeordnet, aber kein Fehler, solange die Action fehlt. Der Test weiter unten greift, sobald
 * sie existiert.
 */
const NOT_YET_EVERYWHERE = new Set(['portal/_actions/address-actions.ts#addressHistoryAction']);

/** Actions ohne Anmeldung (Plan B §1.5: Login, Passwort vergessen/zurücksetzen, Einladung). */
const PUBLIC_ACTIONS = [
  'forgot-password/actions.ts#requestPasswordResetAction',
  'invite/[token]/actions.ts#acceptInviteAction',
  'login/actions.ts#loginAction',
  'login/actions.ts#verifySecondFactorAction',
  'reset-password/[token]/actions.ts#resetPasswordAction',
];

let world: World;
let foreignBefore: string;
let gatewaysBefore: string;

const forbiddenAtEntrypoint = (result: ActionResult<unknown>): boolean =>
  !result.ok &&
  result.error.status === 403 &&
  result.error.code === 'forbidden' &&
  result.error.details?.check === 'entrypoint';

beforeAll(async () => {
  for (const file of actionFiles) {
    const loaded = (await import(/* @vite-ignore */ path.join(srcRoot, file))) as Record<
      string,
      unknown
    >;
    for (const [exportName, value] of Object.entries(loaded)) {
      const meta = wrapperMeta(value);
      if (!meta) continue;
      actions.push({
        name: `${file}#${exportName}`,
        file,
        exportName,
        fn: value as AnyAction,
        meta,
      });
    }
  }
  world = await createWorld();
  foreignBefore = await snapshotForeignState(world);
  gatewaysBefore = await snapshotGateways();
});

describe('Bestandsaufnahme', () => {
  it('es gibt Server Actions, und alle tragen das Wrapper-Kennzeichen', () => {
    expect(actionFiles.length).toBeGreaterThanOrEqual(20);
    expect(actions.length).toBeGreaterThanOrEqual(60);
    expect(actions.every((a) => a.meta.kind === 'action' || a.meta.kind === 'public-action')).toBe(
      true,
    );
  });

  it('Actions ohne Anmeldung: genau die Ausnahmeliste', () => {
    const open = actions.filter((a) => a.meta.kind === 'public-action').map((a) => a.name);
    expect(open.map((n) => PUBLIC_ACTIONS.find((p) => n.endsWith(p)) ?? n).sort()).toEqual(
      [...PUBLIC_ACTIONS].sort(),
    );
  });

  it('alles unter (staff) ist auf die Zielgruppe „staff“ beschränkt', () => {
    const loose = actions
      .filter((a) => a.file.startsWith('app/(staff)/'))
      .filter((a) => a.meta.audience !== 'staff')
      .map((a) => a.name);
    expect(loose).toEqual([]);
  });

  it('jede Action, die Kunden erreichen können, ist geprüft und eingeordnet', () => {
    const reachable = actions
      .filter((a) => a.meta.kind === 'action' && a.meta.audience !== 'staff')
      .map((a) => a.name);
    const unknown = reachable.filter(
      (name) => !Object.keys(NON_STAFF_ACTIONS).some((known) => name.endsWith(known)),
    );
    expect(unknown).toEqual([]);
    const stale = Object.keys(NON_STAFF_ACTIONS)
      .filter((known) => !NOT_YET_EVERYWHERE.has(known))
      .filter((known) => !reachable.some((name) => name.endsWith(known)));
    expect(stale).toEqual([]);
  });

  it('kein Recht fehlt: Betreiber-Actions verlangen ein Recht, Portal-Actions die Zielgruppe', () => {
    for (const a of actions.filter((x) => x.file.startsWith('app/(staff)/'))) {
      expect(a.meta.permission, a.name).not.toBeNull();
    }
    for (const a of actions.filter((x) => x.file.startsWith('app/(portal)/'))) {
      expect(a.meta.audience, a.name).toBe('customer');
      expect(a.meta.permission, a.name).not.toBeNull();
    }
  });
});

describe('Portal-Akteur ruft Betreiber-Actions direkt auf', () => {
  it('jede Action der Zielgruppe „staff“: 403 in der Vorprüfung, für jede Kundenrolle', async () => {
    const staffActions = actions.filter((a) => a.meta.audience === 'staff');
    expect(staffActions.length).toBeGreaterThanOrEqual(50);
    for (const a of staffActions) {
      for (const subject of customerASubjects(world)) {
        // Leere Eingabe und eine mit eigener ID: Die Ablehnung kommt vor der Eingabeprüfung.
        for (const input of [{}, { id: world.netA.id }, undefined, null]) {
          const result = await action(subject, a.fn, input);
          expect(forbiddenAtEntrypoint(result), `${a.name} als ${subject.label}`).toBe(true);
          expect(findLeaks(JSON.stringify(result))).toEqual([]);
        }
      }
    }
  });

  it('„Netz bearbeiten“ am EIGENEN Netz mit vollständig gültiger Eingabe: abgelehnt', async () => {
    const before = await prefixRow(world.netA.id);
    const input = {
      id: world.netA.id,
      version: before!.version,
      name: 'Vom Kunden umbenannt',
      description: null,
      siteId: world.siteA.id,
      status: 'active',
      internalNote: null,
      reason: 'Kunde ändert sein Gateway selbst',
      settings: {
        vlanId: null,
        dnsDomain: null,
        dnsServers: [],
        dhcpMode: 'none',
        dhcpNote: null,
        dhcpRanges: [],
        gateways: [{ address: '10.10.1.254', role: 'primary', isDefaultRoute: true }],
      },
    };
    for (const subject of customerASubjects(world)) {
      for (const name of [
        'edit/actions.ts#editNetworkAction',
        'edit/actions.ts#previewEditNetworkAction',
      ]) {
        const result = await action(subject, byName(name).fn, input);
        expect(forbiddenAtEntrypoint(result), `${name} als ${subject.label}`).toBe(true);
      }
      const viaApi = await api(subject, 'PUT', `/v1/networks/${world.netA.id}/settings`, {
        body: { ...input, id: undefined },
      });
      expect(viaApi.status).toBe(403);
      const preview = await api(subject, 'POST', `/v1/networks/${world.netA.id}/settings/preview`, {
        body: { ...input, id: undefined },
      });
      expect(preview.status).toBe(403);
    }
    expect(await prefixRow(world.netA.id)).toEqual(before);
    expect(await snapshotGateways()).toBe(gatewaysBefore);
  });

  it('Netz anlegen, zuteilen, aufteilen, löschen, zuweisen: abgelehnt', async () => {
    const { aAdmin } = world.subjects;
    const attempts: [string, unknown][] = [
      [
        'networks/new/actions.ts#createNetworkAction',
        { cidr: '10.10.9.0/24', settings: { gateways: [] } },
      ],
      ['prefixes/actions.ts#createContainerAction', { cidr: '172.16.0.0/12' }],
      ['prefixes/actions.ts#allocateAction', { id: world.root4.id, prefixLen: 24 }],
      ['prefixes/actions.ts#splitAction', { id: world.netA.id, prefixLen: 25 }],
      ['prefixes/actions.ts#removeAction', { id: world.netA.id }],
      [
        'customers/assignment-actions.ts#assignCustomerAction',
        { targetType: 'prefix', targetId: world.netB.id, customerId: world.customerA.id },
      ],
      [
        'customers/assignment-actions.ts#releaseCustomerAction',
        { targetType: 'prefix', targetId: world.netB.id },
      ],
      ['customers/actions.ts#updateCustomerAction', { id: world.customerA.id, name: 'Neu' }],
      ['admin/users/actions.ts#setUserRolesAction', { id: aAdmin.userId, roles: [] }],
      ['admin/system/updates/actions.ts#startUpdateAction', { version: '9.9.9' }],
    ];
    for (const [name, input] of attempts) {
      const result = await action(aAdmin, byName(name).fn, input);
      expect(forbiddenAtEntrypoint(result), name).toBe(true);
    }
  });
});

describe('Betreiber-Akteur ruft Portal-Actions auf', () => {
  it('Zielgruppe „customer“: 403 für Betreiber', async () => {
    for (const a of actions.filter((x) => x.meta.audience === 'customer')) {
      const result = await action(world.subjects.sa, a.fn, {});
      expect(forbiddenAtEntrypoint(result), a.name).toBe(true);
    }
  });
});

describe('Portal-Actions wirken nur im eigenen Mandanten', () => {
  const portal = (name: string) => byName(`portal/_actions/address-actions.ts#${name}`).fn;

  it('Adress-Actions mit IDs von Kunde B oder internen Objekten: not_found', async () => {
    const foreignAddresses = [
      world.addressB.id,
      world.sharedB.id,
      world.sharedInternal.id,
      world.internalAddress.id,
    ];
    for (const subject of [world.subjects.aAdmin, world.subjects.aUser]) {
      for (const id of foreignAddresses) {
        const version = (await addressRow(id))!.version;
        expect(
          actionCode(
            await action(subject, portal('updateAddressAction'), { id, version, description: 'x' }),
          ),
        ).toBe('not_found');
        expect(
          actionCode(await action(subject, portal('releaseAddressAction'), { id, version })),
        ).toBe('not_found');
        expect(
          actionCode(
            await action(subject, portal('bulkAddressAction'), {
              action: 'release',
              ids: [world.addressA.id, id],
            }),
          ),
        ).toBe('not_found');
      }
      for (const [networkId, address] of [
        [world.netB.id, '10.66.2.210'],
        [world.netInternal.id, '10.88.4.210'],
      ] as const) {
        expect(
          actionCode(await action(subject, portal('createAddressAction'), { networkId, address })),
        ).toBe('not_found');
        expect(
          actionCode(
            await action(subject, portal('allocateAddressAction'), { networkId, count: 1 }),
          ),
        ).toBe('not_found');
        expect(
          actionCode(
            await action(subject, portal('nextFreeAddressAction'), { networkId, count: 1 }),
          ),
        ).toBe('not_found');
      }
    }
    // Die eigene Adresse aus dem gemischten Bulk-Aufruf ist noch da.
    expect(await addressRow(world.addressA.id)).toBeDefined();
  });

  it('Verlauf einer Adresse: nur für eigene Adressen, ohne interne Akteure', async () => {
    const history = actions.find((a) =>
      a.name.endsWith('portal/_actions/address-actions.ts#addressHistoryAction'),
    );
    // Die Action kommt mit der UI-Verdrahtung (Welle 3); ohne sie gibt es nichts zu prüfen.
    if (!history) return;
    for (const subject of customerASubjects(world)) {
      for (const id of [
        world.addressB.id,
        world.sharedB.id,
        world.sharedInternal.id,
        world.internalAddress.id,
        world.gatewayB.addressId,
        987_654_321,
      ]) {
        const result = await action(subject, history.fn, { id });
        expect(actionCode(result), `${subject.label} → Adresse ${id}`).toBe('not_found');
        expect(findLeaks(JSON.stringify(result))).toEqual([]);
      }
      const own = await action(subject, history.fn, { id: world.addressA.id });
      expect(own.ok, JSON.stringify(own)).toBe(true);
      expect(findLeaks(JSON.stringify(own))).toEqual([]);
    }
  });

  it('Betreiber-Felder sind im Kunden-Schema nicht vorhanden (staff_locked, interne Notiz, DHCP)', async () => {
    const { aAdmin } = world.subjects;
    const version = (await addressRow(world.addressA.id))!.version;
    for (const patch of [
      { staffLocked: false },
      { internalNote: 'x' },
      { status: 'dhcp' },
      { status: 'gateway' },
      { customerId: world.customerA.id },
      { networkId: world.netB.id },
      { address: '10.10.1.99' },
    ]) {
      const result = await action(aAdmin, portal('updateAddressAction'), {
        id: world.addressA.id,
        version,
        ...patch,
      });
      expect(actionCode(result), JSON.stringify(patch)).toBe('validation_failed');
    }
    expect((await addressRow(world.addressA.id))!.version).toBe(version);
  });

  it('eigenes Netz: Gateway, gesperrte Adresse und DHCP-Bereich bleiben geschützt', async () => {
    const { aAdmin } = world.subjects;
    const gateway = (await addressRow(world.gatewayA.addressId))!;
    expect(
      actionCode(
        await action(aAdmin, portal('updateAddressAction'), {
          id: gateway.id,
          version: gateway.version,
          hostname: 'gw.alpha.example.test',
        }),
      ),
    ).toBe('gateway_protected');
    expect(
      actionCode(
        await action(aAdmin, portal('releaseAddressAction'), {
          id: gateway.id,
          version: gateway.version,
        }),
      ),
    ).toBe('gateway_protected');

    const locked = (await addressRow(world.lockedA.id))!;
    const lockedResult = await action(aAdmin, portal('updateAddressAction'), {
      id: locked.id,
      version: locked.version,
      hostname: 'neu.alpha.example.test',
    });
    expect(['staff_locked', 'forbidden']).toContain(actionCode(lockedResult));
    expect((await addressRow(locked.id))!.hostname).toBe('core.alpha.example.test');

    const inDhcp = await action(aAdmin, portal('createAddressAction'), {
      networkId: world.netA.id,
      address: '10.10.1.120',
    });
    expect(['address_in_dhcp_range', 'forbidden']).toContain(actionCode(inDhcp));
    expect(await snapshotGateways()).toBe(gatewaysBefore);
  });

  it('Benutzerverwaltung im Portal: keine Benutzer anderer Kunden, keine Betreiberrollen', async () => {
    const { aAdmin, aUser, bUser, bAdmin, op } = world.subjects;
    const users = (name: string) => byName(`portal/users/actions.ts#${name}`).fn;

    for (const victim of [bUser, bAdmin, op]) {
      expect(
        actionCode(
          await action(aAdmin, users('setPortalUserStatusAction'), {
            userId: victim.userId,
            status: 'disabled',
          }),
        ),
      ).toBe('not_found');
      expect(
        actionCode(
          await action(aAdmin, users('setPortalUserRoleAction'), {
            userId: victim.userId,
            role: 'readonly',
          }),
        ),
      ).toBe('not_found');
    }
    // Kunde-Benutzer (ohne `customer_user.manage`) erreicht die Actions gar nicht.
    for (const name of [
      'createPortalUserAction',
      'setPortalUserRoleAction',
      'setPortalUserStatusAction',
    ]) {
      expect(forbiddenAtEntrypoint(await action(aUser, users(name), {})), name).toBe(true);
    }
    // Betreiberrollen und fremder Kunde sind im Schema bzw. im Service ausgeschlossen.
    for (const input of [
      { email: 'x1@alpha.example.test', displayName: 'X', role: 'superadmin' },
      { email: 'x2@alpha.example.test', displayName: 'X', role: 'operator' },
    ]) {
      expect(actionCode(await action(aAdmin, users('createPortalUserAction'), input))).toBe(
        'validation_failed',
      );
    }
    const otherCustomer = await action(aAdmin, users('createPortalUserAction'), {
      customerId: world.customerB.id,
      email: 'x3@alpha.example.test',
      displayName: 'X',
      role: 'customer_admin',
    });
    expect(['not_found', 'forbidden']).toContain(actionCode(otherCustomer));
    expect(
      actionCode(
        await action(aAdmin, users('setPortalUserRoleAction'), {
          userId: aUser.userId,
          role: 'netadmin',
        }),
      ),
    ).toBe('validation_failed');
  });
});

describe('Konto-Actions: IDs anderer Benutzer', () => {
  const account = (name: string) => byName(`account/security/actions.ts#${name}`).fn;

  it('fremde Session widerrufen: abgelehnt, die Session bleibt gültig', async () => {
    const { aAdmin, bAdmin, sa } = world.subjects;
    for (const victim of [bAdmin, sa]) {
      const result = await action(aAdmin, account('revokeSessionAction'), { id: victim.sessionId });
      expect(result.ok ? 'ok' : result.error.code).toBe('not_found');
      expect(await sessionService.validate(victim.sessionToken!)).not.toBeNull();
    }
  });

  it('fremdes API-Token widerrufen: abgelehnt, das Token bleibt gültig', async () => {
    const { aAdmin, bAdmin } = world.subjects;
    const created = await action(bAdmin, account('createApiTokenAction'), {
      name: 'Token von B',
      scopes: ['prefix.read'],
      readOnly: true,
      expiresInDays: 30,
    });
    expect(created.ok, JSON.stringify(created)).toBe(true);
    const { token, dto } = (created as { ok: true; data: { token: string; dto: { id: number } } })
      .data;

    const result = await action(aAdmin, account('revokeApiTokenAction'), { id: dto.id });
    expect(result.ok ? 'ok' : result.error.code).toBe('not_found');
    const stillWorks = await api(withBearer(bAdmin, token), 'GET', '/v1/prefixes');
    expect(stillWorks.status).toBe(200);
  });
});

describe('Ohne Anmeldung, mit API-Token, von fremder Herkunft', () => {
  it('ohne Session: jede angemeldete Action antwortet unauthenticated', async () => {
    for (const a of actions.filter((x) => x.meta.kind === 'action')) {
      const result = await action(ANONYMOUS, a.fn, {});
      expect(actionCode(result), a.name).toBe('unauthenticated');
    }
  });

  it('abgelaufene bzw. widerrufene Session: unauthenticated', async () => {
    const victim = await (await import('./support/harness')).newSession(world.subjects.na);
    await sessionService.revoke(victim.sessionId!);
    for (const a of actions.filter((x) => x.meta.kind === 'action').slice(0, 15)) {
      expect(actionCode(await action(victim, a.fn, {})), a.name).toBe('unauthenticated');
    }
  });

  it('API-Tokens haben in Server Actions nichts verloren', async () => {
    const { sa } = world.subjects;
    const created = await action(
      sa,
      byName('account/security/actions.ts#createApiTokenAction').fn,
      { name: 'SA-Token', scopes: [], readOnly: false, expiresInDays: 1 },
    );
    expect(created.ok, JSON.stringify(created)).toBe(true);
    const token = (created as { ok: true; data: { token: string } }).data.token;
    const bearer: Subject = withBearer(sa, token);
    for (const a of actions.filter((x) => x.meta.kind === 'action')) {
      const result = await action(bearer, a.fn, {});
      expect(result.ok, a.name).toBe(false);
      expect(actionCode(result), a.name).toBe('forbidden');
    }
  });

  it('fremde Herkunft: csrf_failed – auch für Actions ohne Anmeldung', async () => {
    for (const a of actions) {
      for (const headers of [
        { origin: FOREIGN_ORIGIN },
        { origin: 'null' },
        { origin: null, headers: { 'sec-fetch-site': 'cross-site' } },
        { origin: null, headers: { 'sec-fetch-site': 'same-site' } },
      ]) {
        const result = await action(world.subjects.sa, a.fn, {}, headers);
        expect(actionCode(result), `${a.name} ${JSON.stringify(headers)}`).toBe('csrf_failed');
      }
    }
  });
});

describe('Nachher', () => {
  it('keine fremde Zeile und kein Gateway wurde verändert', async () => {
    expect(await snapshotForeignState(world)).toBe(foreignBefore);
    expect(await snapshotGateways()).toBe(gatewaysBefore);
  });
});
