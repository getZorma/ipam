/**
 * Routentabelle aller HTTP-Endpunkte (REST `/api/v1` nach Plan A §3.7 sowie Auth-, Health- und
 * System-Endpunkte nach Plan B). Einzige Quelle für:
 *   - die Zuordnung Endpunkt → Arbeitspaket (wer besitzt welche `route.ts`),
 *   - das Recht der Grobprüfung im Wrapper,
 *   - Matrix-Tests je Route × Rolle (AP-02/AP-17) und die OpenAPI-Zusammenführung (Welle 3).
 *
 * `tests/unit/api-routes.test.ts` schlägt fehl, wenn eine `route.ts` existiert, die hier
 * nicht steht – oder umgekehrt. Neue Endpunkte trägt der Koordinator ein.
 *
 * Dynamische Segmente heißen einheitlich `[id]` (Next.js erlaubt je Ebene nur einen Namen).
 */
import type { Permission } from '../authz/permissions';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface ApiRouteDef {
  method: HttpMethod;
  /** Pfad ab `/api`, dynamische Segmente in Next-Schreibweise. */
  path: string;
  /** Recht(e) der Grobprüfung (eines genügt); `null` = nur angemeldet; `'public'` = ohne Anmeldung. */
  permission: Permission | readonly Permission[] | null | 'public';
  /** Arbeitspaket, das den Handler implementiert. */
  owner: string;
  /** Nur für diese Zielgruppe (sonst beide; das Kundenportal nutzt dieselben Endpunkte). */
  audience?: 'staff';
  /** Nie per API-Token. */
  sessionOnly?: boolean;
  summary: string;
}

const r = (
  method: HttpMethod,
  path: string,
  permission: ApiRouteDef['permission'],
  owner: string,
  summary: string,
  extra: Pick<ApiRouteDef, 'audience' | 'sessionOnly'> = {},
): ApiRouteDef => ({ method, path, permission, owner, summary, ...extra });

const STAFF = { audience: 'staff' } as const;
const STAFF_SESSION = { audience: 'staff', sessionOnly: true } as const;

export const API_ROUTES: readonly ApiRouteDef[] = [
  // --- Stammdaten (AP-04) ---------------------------------------------------------------
  r('GET', '/v1/sites', 'site.read', 'AP-04', 'Standorte auflisten', STAFF),
  r('POST', '/v1/sites', 'site.write', 'AP-04', 'Standort anlegen', STAFF),
  r('GET', '/v1/sites/[id]', 'site.read', 'AP-04', 'Standort lesen', STAFF),
  r('PATCH', '/v1/sites/[id]', 'site.write', 'AP-04', 'Standort ändern', STAFF),
  r('DELETE', '/v1/sites/[id]', 'site.write', 'AP-04', 'Standort löschen (Soft-Delete)', STAFF),
  r('POST', '/v1/sites/[id]/restore', 'site.write', 'AP-04', 'Standort wiederherstellen', STAFF),
  r('GET', '/v1/vlans', 'site.read', 'AP-04', 'VLANs auflisten', STAFF),
  r('POST', '/v1/vlans', 'vlan.write', 'AP-04', 'VLAN anlegen', STAFF),
  r('GET', '/v1/vlans/[id]', 'site.read', 'AP-04', 'VLAN lesen', STAFF),
  r('PATCH', '/v1/vlans/[id]', 'vlan.write', 'AP-04', 'VLAN ändern', STAFF),
  r('DELETE', '/v1/vlans/[id]', 'vlan.write', 'AP-04', 'VLAN löschen (Soft-Delete)', STAFF),
  r('POST', '/v1/vlans/[id]/restore', 'vlan.write', 'AP-04', 'VLAN wiederherstellen', STAFF),
  r('GET', '/v1/customers', 'customer.read', 'AP-04', 'Kunden auflisten'),
  r('POST', '/v1/customers', 'customer.write', 'AP-04', 'Kunde anlegen', STAFF),
  r('GET', '/v1/customers/[id]', 'customer.read', 'AP-04', 'Kunde lesen'),
  r('PATCH', '/v1/customers/[id]', 'customer.write', 'AP-04', 'Kunde ändern', STAFF),
  r(
    'DELETE',
    '/v1/customers/[id]',
    'customer.delete',
    'AP-04',
    'Kunde löschen (Soft-Delete)',
    STAFF,
  ),
  r(
    'POST',
    '/v1/customers/[id]/restore',
    'customer.delete',
    'AP-04',
    'Kunde wiederherstellen',
    STAFF,
  ),

  // --- Prefixe (AP-07) ------------------------------------------------------------------
  r('GET', '/v1/prefixes', 'prefix.read', 'AP-07', 'Prefixe auflisten/filtern'),
  r('POST', '/v1/prefixes', 'prefix.write', 'AP-07', 'Container anlegen', STAFF),
  r('GET', '/v1/prefixes/[id]', 'prefix.read', 'AP-07', 'Prefix lesen'),
  r('PATCH', '/v1/prefixes/[id]', 'prefix.write', 'AP-07', 'Container-Metadaten ändern', STAFF),
  r('DELETE', '/v1/prefixes/[id]', 'prefix.write', 'AP-07', 'Prefix löschen (Papierkorb)', STAFF),
  r('POST', '/v1/prefixes/[id]/restore', 'prefix.write', 'AP-07', 'Prefix wiederherstellen', STAFF),
  r('GET', '/v1/prefixes/[id]/children', 'prefix.read', 'AP-07', 'Direkte Kinder'),
  r(
    'GET',
    '/v1/prefixes/[id]/free',
    'prefix.next_free',
    'AP-07',
    'Freie Blöcke eines Containers',
    STAFF,
  ),
  r(
    'GET',
    '/v1/prefixes/[id]/next-free',
    'prefix.next_free',
    'AP-07',
    'Nächstes freies Netz (Vorschau)',
    STAFF,
  ),
  r(
    'POST',
    '/v1/prefixes/[id]/allocate',
    'prefix.allocate',
    'AP-07',
    'Netz aus Container zuteilen',
    STAFF,
  ),
  r('POST', '/v1/prefixes/[id]/split', 'prefix.write', 'AP-07', 'Prefix aufteilen', STAFF),
  r('GET', '/v1/prefixes/[id]/usage', 'prefix.read', 'AP-07', 'Auslastung'),

  // --- Netze (AP-08) --------------------------------------------------------------------
  r(
    'POST',
    '/v1/networks',
    'prefix.write',
    'AP-08',
    'Netz inkl. Einstellungen und Gateways anlegen',
    STAFF,
  ),
  r(
    'GET',
    '/v1/networks/[id]',
    'network.read',
    'AP-08',
    'Netz mit Einstellungen, Gateways, DHCP-Bereichen',
  ),
  r(
    'PUT',
    '/v1/networks/[id]/settings',
    'network.edit',
    'AP-08',
    '„Netz bearbeiten“: vollständiger Zielzustand + Begründung',
    STAFF,
  ),
  r(
    'POST',
    '/v1/networks/[id]/settings/preview',
    'network.edit',
    'AP-08',
    'Differenz und Konflikte ohne Schreiben',
    STAFF,
  ),

  // --- Adressen (AP-09) -----------------------------------------------------------------
  r(
    'GET',
    '/v1/networks/[id]/addresses',
    'address.read',
    'AP-09',
    'Adressen eines Netzes (?view=table für freie Abschnitte)',
  ),
  r('POST', '/v1/networks/[id]/addresses', 'address.write', 'AP-09', 'Adresse anlegen'),
  r(
    'GET',
    '/v1/networks/[id]/addresses/next-free',
    'address.allocate',
    'AP-09',
    'Nächste freie IP (Vorschau)',
  ),
  r(
    'POST',
    '/v1/networks/[id]/addresses/allocate',
    'address.allocate',
    'AP-09',
    'Nächste freie IP belegen',
  ),
  r('GET', '/v1/addresses', 'address.read', 'AP-09', 'Adressen netzübergreifend suchen'),
  r('GET', '/v1/addresses/[id]', 'address.read', 'AP-09', 'Adresse lesen'),
  r(
    'PATCH',
    '/v1/addresses/[id]',
    ['address.write', 'address.edit_assigned'],
    'AP-09',
    'Adresse ändern',
  ),
  r('DELETE', '/v1/addresses/[id]', 'address.write', 'AP-09', 'Adresse freigeben'),
  r('POST', '/v1/addresses/bulk', 'address.write', 'AP-09', 'Bulk-Pflege'),

  // --- Zuweisungen (AP-10) --------------------------------------------------------------
  r(
    'PUT',
    '/v1/prefixes/[id]/assignment',
    'assignment.prefix',
    'AP-10',
    'Netz einem Kunden zuweisen',
    STAFF,
  ),
  r(
    'DELETE',
    '/v1/prefixes/[id]/assignment',
    'assignment.prefix',
    'AP-10',
    'Netz-Zuweisung entziehen',
    STAFF,
  ),
  r(
    'PUT',
    '/v1/addresses/[id]/assignment',
    'assignment.address',
    'AP-10',
    'Einzel-IP einem Kunden zuweisen',
    STAFF,
  ),
  r(
    'DELETE',
    '/v1/addresses/[id]/assignment',
    'assignment.address',
    'AP-10',
    'Einzel-IP-Zuweisung entziehen',
    STAFF,
  ),
  r('GET', '/v1/customers/[id]/assignments', 'customer.read', 'AP-10', 'Zuweisungen eines Kunden'),
  r(
    'GET',
    '/v1/assignments/history',
    'audit.read',
    'AP-10',
    'Wem gehörte Adresse X am Datum Y?',
    STAFF,
  ),

  // --- Audit (AP-03) --------------------------------------------------------------------
  r('GET', '/v1/audit', 'audit.read', 'AP-03', 'Audit-Log durchsuchen', STAFF),
  r('GET', '/v1/prefixes/[id]/history', 'history.read', 'AP-03', 'Verlauf eines Prefix'),
  r('GET', '/v1/networks/[id]/history', 'history.read', 'AP-03', 'Verlauf eines Netzes'),
  r('GET', '/v1/addresses/[id]/history', 'history.read', 'AP-03', 'Verlauf einer Adresse'),
  r('GET', '/v1/customers/[id]/history', 'history.read', 'AP-03', 'Verlauf eines Kunden'),

  // --- Benutzer und Rollen (AP-06) ------------------------------------------------------
  r('GET', '/v1/me', null, 'AP-06', 'Akteur, Rollen, Fähigkeiten'),
  r(
    'GET',
    '/v1/users',
    ['user.manage', 'customer_user.manage'],
    'AP-06',
    'Benutzer auflisten',
    STAFF_SESSION,
  ),
  r(
    'POST',
    '/v1/users',
    ['user.manage', 'customer_user.manage'],
    'AP-06',
    'Benutzer anlegen/einladen',
    STAFF_SESSION,
  ),
  r(
    'GET',
    '/v1/users/[id]',
    ['user.manage', 'customer_user.manage'],
    'AP-06',
    'Benutzer lesen',
    STAFF_SESSION,
  ),
  r(
    'PATCH',
    '/v1/users/[id]',
    ['user.manage', 'customer_user.manage'],
    'AP-06',
    'Benutzer ändern',
    STAFF_SESSION,
  ),
  r(
    'DELETE',
    '/v1/users/[id]',
    ['user.manage', 'customer_user.manage'],
    'AP-06',
    'Benutzer löschen',
    STAFF_SESSION,
  ),
  r(
    'PUT',
    '/v1/users/[id]/roles',
    ['user.manage', 'customer_user.manage'],
    'AP-06',
    'Rollen setzen',
    STAFF_SESSION,
  ),
  r('GET', '/v1/customers/[id]/users', 'customer_user.manage', 'AP-06', 'Benutzer eines Kunden', {
    sessionOnly: true,
  }),
  r('POST', '/v1/customers/[id]/users', 'customer_user.manage', 'AP-06', 'Kundenbenutzer anlegen', {
    sessionOnly: true,
  }),

  // --- Suche und Statistik (AP-15) ------------------------------------------------------
  r('GET', '/v1/search', 'prefix.read', 'AP-15', 'Globale Suche'),
  r('GET', '/v1/stats/overview', 'prefix.read', 'AP-15', 'Dashboard-Kennzahlen'),
  r('GET', '/v1/stats/sites/[id]', 'site.read', 'AP-15', 'Auslastung eines Standorts', STAFF),
  r('GET', '/v1/stats/customers/[id]', 'customer.read', 'AP-15', 'Auslastung eines Kunden'),

  // --- Import/Export (AP-16) ------------------------------------------------------------
  r(
    'GET',
    '/v1/export/[id]',
    'export.csv',
    'AP-16',
    'CSV-Export; [id] = prefixes.csv | addresses.csv | customers.csv | assignments.csv',
  ),
  r(
    'POST',
    '/v1/import/[id]',
    ['import.addresses', 'import.prefixes'],
    'AP-16',
    'CSV hochladen + Probelauf; [id] = addresses | prefixes',
  ),
  r(
    'GET',
    '/v1/import/[id]',
    ['import.addresses', 'import.prefixes'],
    'AP-16',
    'Import-Job lesen; [id] = Job-ID',
  ),
  r(
    'POST',
    '/v1/import/[id]/commit',
    ['import.addresses', 'import.prefixes'],
    'AP-16',
    'Import übernehmen',
  ),

  // --- VPN (AP-B4) ----------------------------------------------------------------------
  r('GET', '/v1/vpn/pools', 'vpn.read', 'AP-B4', 'Transfernetz-Pools', STAFF),
  r('POST', '/v1/vpn/pools', 'vpn.write', 'AP-B4', 'Pool anlegen', STAFF),
  r('PATCH', '/v1/vpn/pools/[id]', 'vpn.write', 'AP-B4', 'Pool ändern', STAFF),
  r('DELETE', '/v1/vpn/pools/[id]', 'vpn.write', 'AP-B4', 'Pool löschen', STAFF),
  r('GET', '/v1/vpn/tunnels', 'vpn.read', 'AP-B4', 'Tunnel auflisten', STAFF),
  r(
    'POST',
    '/v1/vpn/tunnels',
    'vpn.write',
    'AP-B4',
    'Tunnel anlegen (Transfernetz automatisch)',
    STAFF,
  ),
  r('GET', '/v1/vpn/tunnels/[id]', 'vpn.read', 'AP-B4', 'Tunnel lesen', STAFF),
  r('PUT', '/v1/vpn/tunnels/[id]', 'vpn.write', 'AP-B4', 'Tunnel ändern', STAFF),
  r('DELETE', '/v1/vpn/tunnels/[id]', 'vpn.write', 'AP-B4', 'Tunnel löschen', STAFF),
  r('GET', '/v1/vpn/conflicts', 'vpn.read', 'AP-B4', 'Offene Überschneidungen', STAFF),

  // --- Meta -----------------------------------------------------------------------------
  r('GET', '/v1/openapi.json', null, 'AP-17', 'OpenAPI-Dokument (aus den Zod-Schemata)'),

  // --- Health (AP-B5) -------------------------------------------------------------------
  r('GET', '/health/live', 'public', 'AP-B5', 'Prozess läuft'),
  r('GET', '/health/ready', 'public', 'AP-B5', 'DB erreichbar, Schema kompatibel, Version'),

  // --- Auth (AP-B1, AP-B2) --------------------------------------------------------------
  r('POST', '/auth/logout', 'public', 'AP-B1', 'Session beenden'),
  r('GET', '/auth/entra/start', 'public', 'AP-B2', 'OIDC-Login starten'),
  r('GET', '/auth/entra/callback', 'public', 'AP-B2', 'OIDC-Callback'),

  // --- Web-Updater (AP-B8) --------------------------------------------------------------
  r(
    'GET',
    '/admin/system/version',
    'system.update',
    'AP-B8',
    'Installierte Version, Kanal',
    STAFF_SESSION,
  ),
  r(
    'GET',
    '/admin/system/updates',
    'system.update',
    'AP-B8',
    'Verfügbare Versionen, Job-Historie',
    STAFF_SESSION,
  ),
  r(
    'POST',
    '/admin/system/updates',
    'system.update',
    'AP-B8',
    'Update starten (Re-Auth ≤ 5 min)',
    STAFF_SESSION,
  ),
  r(
    'GET',
    '/admin/system/updates/jobs/[id]/stream',
    'system.update',
    'AP-B8',
    'Job-Fortschritt als SSE',
    STAFF_SESSION,
  ),
  r(
    'GET',
    '/admin/system/backups',
    'system.update',
    'AP-B8',
    'Backup-Liste (Metadaten)',
    STAFF_SESSION,
  ),
  r('POST', '/admin/system/backups', 'system.update', 'AP-B8', 'Backup starten', STAFF_SESSION),
  r(
    'POST',
    '/admin/system/rollback',
    'system.update',
    'AP-B8',
    'Auf Vorversion zurück',
    STAFF_SESSION,
  ),

  // --- Entwicklung (AP-00, entfällt mit AP-B1) ------------------------------------------
  r(
    'GET',
    '/dev/login',
    'public',
    'AP-00',
    'Dev-Attrappe: Akteur per Cookie setzen (nur IPAM_DEV_AUTH=1)',
  ),
];
