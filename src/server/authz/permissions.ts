/**
 * Rechte-Namen und Rechte-Matrix als Daten – exakt nach Plan A §2.2, mit den
 * Nutzerentscheidungen aus dem Gesamtplan §5 (keine VRFs; Operator weist Netze/IPs Kunden zu,
 * legt aber keine Netze an; Kunden teilen nicht auf).
 *
 * Diese Datei ist die einzige Quelle für Rolle → Rechte. `can()` (can.ts) und der
 * Matrix-Testgenerator (AP-02) lesen ausschließlich diese Tabelle.
 * Frei von Server-Abhängigkeiten – darf im Client importiert werden.
 */
import type { Role } from '../contracts/enums';

export const PERMISSIONS = [
  'site.read',
  'site.write',
  'vlan.write',
  'prefix.read',
  'prefix.write',
  'network.edit',
  'network.gateways',
  'network.read',
  'address.read',
  'address.write',
  'address.edit_assigned',
  'address.gateway_bypass',
  'address.staff_fields',
  'address.allocate',
  'prefix.next_free',
  'prefix.allocate',
  'assignment.prefix',
  'assignment.address',
  'customer.read',
  'customer.write',
  'customer.delete',
  'customer_user.manage',
  'user.manage',
  'history.read',
  'audit.read',
  'export.csv',
  'import.addresses',
  'import.prefixes',
  'system.settings',
  'system.update',
  'vpn.read',
  'vpn.write',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/**
 * Zellenwerte der Matrix:
 *   allow – ✅ erlaubt im eigenen Scope
 *   read  – 👁 nur lesen (das Recht selbst ist ein Leserecht)
 *   own   – „eig.“: nur Objekte des eigenen Mandanten (Kunden-Scope)
 *   deny  – ❌ nicht erlaubt
 */
export type MatrixCell = 'allow' | 'read' | 'own' | 'deny';

export interface MatrixRow {
  /** Zeilennummer aus A §2.2 (`'1'` … `'27'`); Ergänzungen von AP-00 tragen `E1` … */
  no: string;
  permission: Permission;
  /** Wortlaut der Matrix. */
  label: string;
  /** `read` = verändert nichts (auch für Read-only-Tokens zulässig). */
  access: 'read' | 'write';
  cells: Readonly<Record<Role, MatrixCell>>;
  /** Rollen, für die das Recht nur mit globalem Scope gilt (Zeile 2: NA „nur global“). */
  globalOnly?: readonly Role[];
  /** Fußnoten der Matrix (¹ … ⁶) – Einschränkungen, die der Service durchsetzt. */
  footnotes?: Partial<Record<Role, string>>;
  /** Nie per API-Token (B §1.6). */
  tokenForbidden?: boolean;
  /** Nicht Teil von A §2.2, sondern von AP-00 abgeleitet (siehe `note`). */
  supplement?: boolean;
  note?: string;
}

const row = (
  no: string,
  permission: Permission,
  label: string,
  access: 'read' | 'write',
  cells: [
    SA: MatrixCell,
    NA: MatrixCell,
    OP: MatrixCell,
    RO: MatrixCell,
    KA: MatrixCell,
    KB: MatrixCell,
  ],
  extra: Omit<MatrixRow, 'no' | 'permission' | 'label' | 'access' | 'cells'> = {},
): MatrixRow => ({
  no,
  permission,
  label,
  access,
  cells: {
    superadmin: cells[0],
    netadmin: cells[1],
    operator: cells[2],
    readonly: cells[3],
    customer_admin: cells[4],
    customer_user: cells[5],
  },
  ...extra,
});

const FN1 = 'Kunden sehen nur Standortname und VLAN-ID an ihren eigenen Netzen.';
const FN2 =
  'In eigenen Netzen vollständig; in geteilten Netzen (nur Einzel-IPs): CIDR, Maske, Gateways, DNS – aber keine fremden Adressen.';
const FN3 =
  'Nur die Felder hostname, description, mac, status (assigned/reserved); nicht bei staff_locked oder Gateway; nicht innerhalb von DHCP-Bereichen.';
const FN5 = 'Nur Rollen KA/KB/RO beim eigenen Kunden.';
const FN6 = 'Nur Einträge zu eigenen Objekten; interne Akteure erscheinen als „Betreiber“.';

export const PERMISSION_MATRIX: readonly MatrixRow[] = [
  row(
    '1',
    'site.read',
    'Standorte, VLANs lesen',
    'read',
    ['allow', 'allow', 'allow', 'read', 'deny', 'deny'],
    { footnotes: { customer_admin: FN1, customer_user: FN1 } },
  ),
  row(
    '2',
    'site.write',
    'Standorte anlegen/ändern/löschen',
    'write',
    ['allow', 'allow', 'deny', 'deny', 'deny', 'deny'],
    { globalOnly: ['netadmin'] },
  ),
  row('3', 'vlan.write', 'VLANs pflegen', 'write', [
    'allow',
    'allow',
    'deny',
    'deny',
    'deny',
    'deny',
  ]),
  row('4', 'prefix.read', 'Prefixe/Netze lesen', 'read', [
    'allow',
    'allow',
    'allow',
    'read',
    'own',
    'own',
  ]),
  row(
    '5',
    'prefix.write',
    'Prefix/Netz anlegen, umhängen, teilen, löschen, wiederherstellen',
    'write',
    ['allow', 'allow', 'deny', 'deny', 'deny', 'deny'],
  ),
  row(
    '6',
    'network.edit',
    'Netz bearbeiten (Name, Beschreibung, Standort, VLAN, DNS, DHCP-Bereiche)',
    'write',
    ['allow', 'allow', 'deny', 'deny', 'deny', 'deny'],
  ),
  row(
    '7',
    'network.gateways',
    'Gateways festlegen/ändern/entfernen (nur innerhalb von #6, mit Begründung)',
    'write',
    ['allow', 'allow', 'deny', 'deny', 'deny', 'deny'],
  ),
  row(
    '8',
    'network.read',
    'Netzeinstellungen und Gateways ansehen',
    'read',
    ['allow', 'allow', 'allow', 'read', 'own', 'own'],
    { footnotes: { customer_admin: FN2, customer_user: FN2 } },
  ),
  row(
    '9',
    'address.write',
    'Adresse anlegen/ändern/freigeben (nicht Gateway)',
    'write',
    ['allow', 'allow', 'allow', 'deny', 'own', 'own'],
    { footnotes: { customer_admin: FN3, customer_user: FN3 } },
  ),
  row(
    '10',
    'address.edit_assigned',
    'Hostname/Beschreibung einer einzeln zugewiesenen IP ändern',
    'write',
    ['allow', 'allow', 'allow', 'deny', 'own', 'own'],
  ),
  row(
    '11',
    'address.gateway_bypass',
    'Gateway-Adresse über die Adresspflege ändern, löschen oder vergeben',
    'write',
    ['deny', 'deny', 'deny', 'deny', 'deny', 'deny'],
    {
      note: 'Für niemanden – auch nicht Superadmin. Das Recht existiert nur, damit Tests die Zeile prüfen.',
    },
  ),
  row('12', 'address.staff_fields', 'staff_locked setzen, interne Notizen', 'write', [
    'allow',
    'allow',
    'allow',
    'deny',
    'deny',
    'deny',
  ]),
  row('13', 'address.allocate', 'Nächste freie IP suchen und belegen', 'write', [
    'allow',
    'allow',
    'allow',
    'deny',
    'own',
    'own',
  ]),
  row('14', 'prefix.next_free', 'Nächstes freies Netz suchen (Vorschau)', 'read', [
    'allow',
    'allow',
    'allow',
    'read',
    'deny',
    'deny',
  ]),
  row(
    '15',
    'prefix.allocate',
    'Netz aus Container zuteilen (legt Netz an)',
    'write',
    ['allow', 'allow', 'deny', 'deny', 'deny', 'deny'],
    { note: 'Nutzerentscheidung 4: Operator legt keine Netze an.' },
  ),
  row(
    '16',
    'assignment.prefix',
    'Netz ↔ Kunde zuweisen/entziehen',
    'write',
    ['allow', 'allow', 'allow', 'deny', 'deny', 'deny'],
    { note: 'Nutzerentscheidung 4: Operator darf Netze Kunden zuweisen.' },
  ),
  row('17', 'assignment.address', 'Einzel-IP ↔ Kunde zuweisen/entziehen', 'write', [
    'allow',
    'allow',
    'allow',
    'deny',
    'deny',
    'deny',
  ]),
  row('18', 'customer.write', 'Kunden anlegen/ändern', 'write', [
    'allow',
    'allow',
    'allow',
    'deny',
    'deny',
    'deny',
  ]),
  row('19', 'customer.delete', 'Kunden löschen', 'write', [
    'allow',
    'allow',
    'deny',
    'deny',
    'deny',
    'deny',
  ]),
  row(
    '20',
    'customer_user.manage',
    'Kundenbenutzer verwalten',
    'write',
    ['allow', 'allow', 'deny', 'deny', 'own', 'deny'],
    { footnotes: { customer_admin: FN5 }, tokenForbidden: true },
  ),
  row(
    '21',
    'user.manage',
    'Interne Benutzer und Rollen verwalten',
    'write',
    ['allow', 'deny', 'deny', 'deny', 'deny', 'deny'],
    { tokenForbidden: true },
  ),
  row(
    '22',
    'history.read',
    'Verlauf eines sichtbaren Objekts ansehen',
    'read',
    ['allow', 'allow', 'allow', 'read', 'own', 'own'],
    { footnotes: { customer_admin: FN6, customer_user: FN6 } },
  ),
  row('23', 'audit.read', 'Audit-Log gesamt durchsuchen', 'read', [
    'allow',
    'allow',
    'deny',
    'read',
    'deny',
    'deny',
  ]),
  row('24', 'export.csv', 'CSV-Export (nur sichtbare Daten)', 'read', [
    'allow',
    'allow',
    'allow',
    'allow',
    'own',
    'own',
  ]),
  row('25', 'import.addresses', 'CSV-Import Adressen', 'write', [
    'allow',
    'allow',
    'allow',
    'deny',
    'own',
    'deny',
  ]),
  row('26', 'import.prefixes', 'CSV-Import Prefixe/Netze (inkl. Gateways)', 'write', [
    'allow',
    'allow',
    'deny',
    'deny',
    'deny',
    'deny',
  ]),
  row(
    '27',
    'system.settings',
    'Systemeinstellungen (inkl. Login-Anbieter, 2FA-Richtlinie)',
    'write',
    ['allow', 'deny', 'deny', 'deny', 'deny', 'deny'],
    {
      tokenForbidden: true,
      note: 'Zeile 27 aus A ist in system.settings, system.update und vpn.* aufgeteilt.',
    },
  ),
  row(
    '27',
    'system.update',
    'Updater, Backups, Rollback',
    'write',
    ['allow', 'deny', 'deny', 'deny', 'deny', 'deny'],
    { tokenForbidden: true },
  ),

  // --- Ergänzungen (nicht als eigene Zeile in A §2.2) ---------------------------------
  row(
    'E1',
    'address.read',
    'Adressen lesen',
    'read',
    ['allow', 'allow', 'allow', 'read', 'own', 'own'],
    {
      supplement: true,
      footnotes: { customer_admin: FN2, customer_user: FN2 },
      note: 'Folgt Zeile 4/8: wer das Netz sieht, sieht dessen Adressen; Kunden in geteilten Netzen nur die eigenen.',
    },
  ),
  row(
    'E2',
    'customer.read',
    'Kunden lesen',
    'read',
    ['allow', 'allow', 'allow', 'read', 'own', 'own'],
    {
      supplement: true,
      note: 'Betreiber sehen Kunden; Kundenbenutzer nur den eigenen Mandanten (ohne interne Notiz).',
    },
  ),
  row(
    'E3',
    'vpn.read',
    'VPN-Dokumentation lesen',
    'read',
    ['allow', 'allow', 'allow', 'read', 'deny', 'deny'],
    { supplement: true, note: 'B §2.1: Kunden sehen das VPN-Modul nicht; Operator lesend.' },
  ),
  row(
    'E4',
    'vpn.write',
    'VPN-Tunnel und Transfernetz-Pools pflegen',
    'write',
    ['allow', 'allow', 'deny', 'deny', 'deny', 'deny'],
    {
      supplement: true,
      note: 'B §2.1: Schreibrechte NetAdmin/Superadmin (A Zeile 27 nennt nur SA – siehe docs/ARBEITSPAKETE.md, offene Punkte).',
    },
  ),
];

const rowByPermission = new Map<Permission, MatrixRow>(
  PERMISSION_MATRIX.map((r) => [r.permission, r]),
);

export function matrixRow(permission: Permission): MatrixRow {
  const found = rowByPermission.get(permission);
  if (!found) throw new Error(`Recht ohne Matrixzeile: ${permission}`);
  return found;
}

/** Rolle → Rechte (alle Zellen außer `deny`), abgeleitet aus der Matrix. */
export const ROLE_PERMISSIONS: Readonly<Record<Role, ReadonlySet<Permission>>> = (() => {
  const result = {
    superadmin: new Set<Permission>(),
    netadmin: new Set<Permission>(),
    operator: new Set<Permission>(),
    readonly: new Set<Permission>(),
    customer_admin: new Set<Permission>(),
    customer_user: new Set<Permission>(),
  } satisfies Record<Role, Set<Permission>>;
  for (const r of PERMISSION_MATRIX) {
    for (const role of Object.keys(result) as Role[]) {
      if (r.cells[role] !== 'deny') result[role].add(r.permission);
    }
  }
  return result;
})();

export function isPermission(value: string): value is Permission {
  return (PERMISSIONS as readonly string[]).includes(value);
}
