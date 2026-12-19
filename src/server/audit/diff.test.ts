import { describe, expect, it } from 'vitest';
import {
  buildDiff,
  buildSnapshot,
  filterDiffForCustomer,
  isSecretField,
  normalizeValue,
  sanitizeDiff,
} from './diff';

describe('buildDiff()', () => {
  it('liefert nur geänderte Felder als [alt, neu]', () => {
    expect(
      buildDiff(
        { hostname: 'a', description: 'x', mac: null },
        { hostname: 'b', description: 'x', mac: null },
      ),
    ).toEqual({ hostname: ['a', 'b'] });
  });

  it('null bei keiner Änderung; fehlende Felder in after gelten als unverändert', () => {
    expect(buildDiff({ a: 1, b: 2 }, { a: 1 })).toBeNull();
    expect(buildDiff({ a: 1, b: 2 }, {})).toBeNull();
  });

  it('undefined und null sind gleich', () => {
    expect(buildDiff({ a: null as string | null }, { a: undefined })).toBeNull();
  });

  it('normalisiert Date, bigint und Buffer', () => {
    const before = { at: new Date('2026-01-01T00:00:00Z'), n: 1n, raw: Buffer.from([1, 2]) };
    const after = { at: new Date('2026-01-02T00:00:00Z'), n: 2n, raw: Buffer.from([1, 3]) };
    expect(buildDiff(before, after)).toEqual({
      at: ['2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z'],
      n: ['1', '2'],
      raw: ['0102', '0103'],
    });
  });

  it('vergleicht verschachtelte Objekte rekursiv mit Punkt-Pfaden', () => {
    expect(
      buildDiff(
        { settings: { dnsDomain: 'a.test', dhcpMode: 'none', nested: { x: 1 } } },
        { settings: { dnsDomain: 'b.test', dhcpMode: 'none', nested: { x: 2 } } },
      ),
    ).toEqual({
      'settings.dnsDomain': ['a.test', 'b.test'],
      'settings.nested.x': [1, 2],
    });
  });

  it('Schlüsselreihenfolge spielt keine Rolle', () => {
    expect(buildDiff({ o: { a: 1, b: 2 } }, { o: { b: 2, a: 1 } })).toBeNull();
  });

  it('vergleicht Listen als Ganzes (Reihenfolge zählt) und legt beide Listen ab', () => {
    const gwBefore = [{ address: '10.0.0.1', role: 'primary' }];
    const gwAfter = [
      { address: '10.0.0.1', role: 'vrrp_vip' },
      { address: '10.0.0.2', role: 'fhrp_member' },
    ];
    expect(buildDiff({ gateways: gwBefore }, { gateways: gwAfter })).toEqual({
      gateways: [gwBefore, gwAfter],
    });
    expect(buildDiff({ dns: ['1.1.1.1', '8.8.8.8'] }, { dns: ['1.1.1.1', '8.8.8.8'] })).toBeNull();
    expect(buildDiff({ dns: ['1.1.1.1', '8.8.8.8'] }, { dns: ['8.8.8.8', '1.1.1.1'] })).toEqual({
      dns: [
        ['1.1.1.1', '8.8.8.8'],
        ['8.8.8.8', '1.1.1.1'],
      ],
    });
  });

  it('ignoriert technische Felder ohne Feldliste', () => {
    expect(
      buildDiff(
        { name: 'a', version: 1, updatedAt: new Date(1), updatedBy: 1 },
        { name: 'a', version: 2, updatedAt: new Date(2), updatedBy: 2 },
      ),
    ).toBeNull();
  });

  it('Feldliste begrenzt den Vergleich', () => {
    expect(
      buildDiff({ a: 1, b: 1, version: 1 }, { a: 2, b: 2, version: 2 }, ['b', 'version']),
    ).toEqual({
      b: [1, 2],
      version: [1, 2],
    });
  });

  it('Secrets erscheinen nie – auch nicht verschachtelt oder in Listen', () => {
    const diff = buildDiff(
      {
        passwordHash: 'old',
        clientSecretEnc: 'x',
        tokenHash: 'h',
        config: { smtpPassword: 'p1', host: 'a' },
        list: [{ secret: 's1', name: 'n' }],
        mustChangePassword: false,
      },
      {
        passwordHash: 'new',
        clientSecretEnc: 'y',
        tokenHash: 'i',
        config: { smtpPassword: 'p2', host: 'b' },
        list: [{ secret: 's2', name: 'm' }],
        mustChangePassword: true,
      },
    );
    expect(diff).toEqual({
      'config.host': ['a', 'b'],
      list: [[{ name: 'n' }], [{ name: 'm' }]],
      mustChangePassword: [false, true],
    });
    expect(JSON.stringify(diff)).not.toMatch(/old|new|p1|p2|s1|s2/);
  });
});

describe('Secrets', () => {
  it.each(['password', 'passwordHash', 'secretEnc', 'clientSecret', 'totpSecret', 'codeHash'])(
    '%s ist ein Secret',
    (key) => expect(isSecretField(key, 'x')).toBe(true),
  );
  it.each(['hostname', 'tokenId', 'passwordChangedAt', 'description'])(
    '%s ist kein Secret',
    (key) => expect(isSecretField(key, 'x')).toBe(false),
  );
  it('boolesche Werte sind nie geheim', () => {
    expect(isSecretField('mustChangePassword', true)).toBe(false);
  });
});

describe('buildSnapshot() / sanitizeDiff()', () => {
  it('Snapshot ohne Secrets, normalisiert', () => {
    expect(
      buildSnapshot('snapshot', {
        cidr: '10.0.0.0/24',
        deletedAt: new Date('2026-01-01T00:00:00Z'),
        passwordHash: 'x',
        gateways: [{ address: '10.0.0.1', tokenHash: 'y' }],
      }),
    ).toEqual({
      snapshot: {
        cidr: '10.0.0.0/24',
        deletedAt: '2026-01-01T00:00:00.000Z',
        gateways: [{ address: '10.0.0.1' }],
      },
    });
  });

  it('sanitizeDiff entfernt Secrets aus beliebigen Differenzen und liefert null bei leer', () => {
    expect(sanitizeDiff({ password: ['a', 'b'], name: ['x', 'y'] })).toEqual({ name: ['x', 'y'] });
    expect(sanitizeDiff({ password: ['a', 'b'] })).toBeNull();
    expect(sanitizeDiff(null)).toBeNull();
    expect(sanitizeDiff({})).toBeNull();
  });

  it('normalizeValue ist JSON-tauglich', () => {
    expect(normalizeValue({ a: undefined, b: Number.NaN, c: new Set([1]), d: () => 1 })).toEqual({
      b: null,
      c: [1],
    });
  });
});

describe('filterDiffForCustomer()', () => {
  it('entfernt interne Felder auf jeder Ebene', () => {
    expect(
      filterDiffForCustomer(
        {
          hostname: ['a', 'b'],
          internalNote: ['x', 'y'],
          staffLocked: [false, true],
          'settings.dhcpNote': ['r1', 'r2'],
          customerId: [null, 5],
          gateways: [[{ address: '10.0.0.1', device: 'rtr1', note: 'intern' }], []],
        },
        'address',
      ),
    ).toEqual({ hostname: ['a', 'b'], gateways: [[{ address: '10.0.0.1' }], []] });
  });

  it('filtert Snapshots', () => {
    expect(
      filterDiffForCustomer(
        { snapshot: { address: '10.0.0.5', internalNote: 'geheim', staffLocked: true } },
        'address',
      ),
    ).toEqual({ snapshot: { address: '10.0.0.5' } });
  });

  it('verbirgt objektbezogene Felder (Kunde: status, require2fa)', () => {
    expect(
      filterDiffForCustomer(
        { name: ['A', 'B'], status: ['active', 'suspended'], require2fa: [false, true] },
        'customer',
      ),
    ).toEqual({ name: ['A', 'B'] });
    expect(filterDiffForCustomer({ status: ['reserved', 'assigned'] }, 'address')).toEqual({
      status: ['reserved', 'assigned'],
    });
  });

  it('null, wenn nichts übrig bleibt', () => {
    expect(filterDiffForCustomer({ internalNote: ['a', 'b'] }, 'prefix')).toBeNull();
    expect(filterDiffForCustomer(null)).toBeNull();
  });
});
