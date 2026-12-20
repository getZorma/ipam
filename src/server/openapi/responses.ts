/**
 * Antworten je Endpunkt für das OpenAPI-Dokument. Eingaben (Pfad, Query, Body) liest
 * `document.ts` direkt aus den Wrapper-Aufrufen der Route Handler; Antworten stehen nicht im
 * Wrapper und werden hier den DTO-Schemata der Verträge zugeordnet.
 *
 * Schlüssel: `<METHODE> <Pfad aus API_ROUTES>`. Der Test neben der Route
 * (`src/app/api/v1/openapi.json/openapi.test.ts`) schlägt fehl, wenn ein Endpunkt der
 * Routentabelle hier fehlt oder ein Eintrag keinen Endpunkt mehr hat.
 */
import { z } from 'zod';
import {
  jobSummarySchema,
  backupMetaSchema,
  jobAcceptedResponseSchema,
} from '@zorma-ipam/updater-contract/schemas';
import {
  addressCustomerDtoSchema,
  addressStaffDtoSchema,
  addressViewRowSchema,
  bulkResultDtoSchema,
} from '../contracts/addresses';
import { assignmentCustomerDtoSchema, assignmentStaffDtoSchema } from '../contracts/assignments';
import { auditCustomerDtoSchema, auditStaffDtoSchema } from '../contracts/audit';
import { customerCustomerDtoSchema, customerStaffDtoSchema } from '../contracts/customers';
import { importJobDtoSchema, importOptionsSchema } from '../contracts/import-export';
import {
  editNetworkPreviewDtoSchema,
  networkCustomerDtoSchema,
  networkStaffDtoSchema,
} from '../contracts/networks';
import {
  freeBlockDtoSchema,
  prefixCustomerDtoSchema,
  prefixStaffDtoSchema,
  restoreResultDtoSchema,
  splitResultDtoSchema,
  usageDtoSchema,
} from '../contracts/prefixes';
import { problemDetailsSchema } from '../contracts/problem';
import {
  scopedStatsDtoSchema,
  searchResultDtoSchema,
  statsOverviewDtoSchema,
} from '../contracts/search';
import { siteDtoSchema, vlanDtoSchema } from '../contracts/sites';
import { healthLiveSchema, healthReadySchema, updateOverviewDtoSchema } from '../contracts/system';
import { meDtoSchema, userCustomerDtoSchema, userStaffDtoSchema } from '../contracts/users';
import {
  prefixWarningsSchema,
  vpnConflictDtoSchema,
  vpnPoolDtoSchema,
  vpnTunnelDtoSchema,
} from '../contracts/vpn';

/** Benannte Schemata unter `components.schemas` – Antworten verweisen per `$ref` darauf. */
export const COMPONENT_SCHEMAS = {
  Problem: problemDetailsSchema,
  Site: siteDtoSchema,
  Vlan: vlanDtoSchema,
  Customer: customerStaffDtoSchema,
  CustomerForCustomer: customerCustomerDtoSchema,
  Prefix: prefixStaffDtoSchema,
  PrefixForCustomer: prefixCustomerDtoSchema,
  Usage: usageDtoSchema,
  FreeBlock: freeBlockDtoSchema,
  SplitResult: splitResultDtoSchema,
  RestoreResult: restoreResultDtoSchema,
  Network: networkStaffDtoSchema,
  NetworkForCustomer: networkCustomerDtoSchema,
  EditNetworkPreview: editNetworkPreviewDtoSchema,
  Address: addressStaffDtoSchema,
  AddressForCustomer: addressCustomerDtoSchema,
  BulkResult: bulkResultDtoSchema,
  Assignment: assignmentStaffDtoSchema,
  AssignmentForCustomer: assignmentCustomerDtoSchema,
  AuditEntry: auditStaffDtoSchema,
  AuditEntryForCustomer: auditCustomerDtoSchema,
  User: userStaffDtoSchema,
  UserForCustomer: userCustomerDtoSchema,
  Me: meDtoSchema,
  SearchResult: searchResultDtoSchema,
  StatsOverview: statsOverviewDtoSchema,
  ScopedStats: scopedStatsDtoSchema,
  ImportJob: importJobDtoSchema,
  VpnPool: vpnPoolDtoSchema,
  VpnTunnel: vpnTunnelDtoSchema,
  VpnConflict: vpnConflictDtoSchema,
  PrefixWarnings: prefixWarningsSchema,
  UpdateOverview: updateOverviewDtoSchema,
  UpdateJob: jobSummarySchema,
  Backup: backupMetaSchema,
  JobAccepted: jobAcceptedResponseSchema,
  HealthLive: healthLiveSchema,
  HealthReady: healthReadySchema,
} satisfies Record<string, z.ZodType>;

/**
 * Form des Antwortkörpers. `schema` ist ein Zod-Schema (benannte Schemata werden zu `$ref`).
 * `forCustomer`: abweichendes DTO für Kundenakteure (AGENTS.md Regel 8) – nur relevant, wenn
 * der Endpunkt nicht auf Betreiber beschränkt ist.
 */
export type BodyShape =
  | { kind: 'schema'; schema: z.ZodType; forCustomer?: z.ZodType }
  /** Keyset-Seite `{ items, nextCursor }`. */
  | { kind: 'page'; schema: z.ZodType; forCustomer?: z.ZodType }
  /** JSON-Array. */
  | { kind: 'list'; schema: z.ZodType; forCustomer?: z.ZodType }
  /** Objekt mit festen Schlüsseln, deren Werte wiederum Formen sind. */
  | { kind: 'object'; properties: Record<string, BodyShape>; optional?: readonly string[] }
  /** Eine von mehreren Formen (z. B. `?view=list|table`). */
  | { kind: 'oneOf'; variants: readonly BodyShape[] }
  /** Schema plus zusätzliche optionale Felder (z. B. `warnings`). */
  | { kind: 'extend'; base: BodyShape; properties: Record<string, BodyShape> };

export interface ResponseSpec {
  /** Erfolgsstatus; Standard 200. */
  status?: 200 | 201 | 202 | 204 | 303;
  description?: string;
  body?: BodyShape;
  /** Abweichender Medientyp der Antwort (CSV, SSE, OpenAPI). */
  contentType?: string;
  /** Weitere dokumentierte Statuscodes mit JSON-Körper derselben Form (z. B. 503 bei `ready`). */
  alsoStatus?: readonly number[];
  /** Request-Body, den der Wrapper nicht kennt (Uploads). */
  multipart?: { fields: z.ZodType; file: string };
  /** Hinweis in der Beschreibung des Endpunkts. */
  note?: string;
}

const one = (schema: z.ZodType, forCustomer?: z.ZodType): BodyShape => ({
  kind: 'schema',
  schema,
  forCustomer,
});
const page = (schema: z.ZodType, forCustomer?: z.ZodType): BodyShape => ({
  kind: 'page',
  schema,
  forCustomer,
});
const list = (schema: z.ZodType, forCustomer?: z.ZodType): BodyShape => ({
  kind: 'list',
  schema,
  forCustomer,
});
const object = (properties: Record<string, BodyShape>): BodyShape => ({
  kind: 'object',
  properties,
});
const withWarnings = (base: BodyShape): BodyShape => ({
  kind: 'extend',
  base,
  properties: { warnings: one(prefixWarningsSchema) },
});

const ok = (body: BodyShape, note?: string): ResponseSpec => ({ body, note });
const created = (body: BodyShape, note?: string): ResponseSpec => ({ status: 201, body, note });
const accepted = (body: BodyShape): ResponseSpec => ({
  status: 202,
  body,
  description: 'Job angenommen – Fortschritt über den Job-Stream.',
});
const noContent: ResponseSpec = { status: 204, description: 'Erledigt, kein Inhalt.' };
const redirect = (description: string): ResponseSpec => ({ status: 303, description });

const site = one(siteDtoSchema);
const vlan = one(vlanDtoSchema);
const customer = one(customerStaffDtoSchema, customerCustomerDtoSchema);
const prefix = one(prefixStaffDtoSchema, prefixCustomerDtoSchema);
const network = one(networkStaffDtoSchema, networkCustomerDtoSchema);
const address = one(addressStaffDtoSchema, addressCustomerDtoSchema);
const history = page(auditStaffDtoSchema, auditCustomerDtoSchema);
const user = one(userStaffDtoSchema);
const tunnel = one(vpnTunnelDtoSchema);
const pool = one(vpnPoolDtoSchema);
const inviteLink = one(z.string().nullable());

const VPN_NOTE =
  'Überschneidet sich der neue Prefix mit einem per VPN verbundenen Standort, wird er trotzdem ' +
  'angelegt; die Antwort enthält dann `warnings.vpnConflicts`.';

export const ROUTE_RESPONSES: Record<string, ResponseSpec> = {
  // --- Stammdaten -----------------------------------------------------------------------
  'GET /v1/sites': ok(page(siteDtoSchema)),
  'POST /v1/sites': created(site),
  'GET /v1/sites/[id]': ok(site),
  'PATCH /v1/sites/[id]': ok(site),
  'DELETE /v1/sites/[id]': noContent,
  'POST /v1/sites/[id]/restore': ok(site),
  'GET /v1/vlans': ok(page(vlanDtoSchema)),
  'POST /v1/vlans': created(vlan),
  'GET /v1/vlans/[id]': ok(vlan),
  'PATCH /v1/vlans/[id]': ok(vlan),
  'DELETE /v1/vlans/[id]': noContent,
  'POST /v1/vlans/[id]/restore': ok(vlan),
  'GET /v1/customers': ok(page(customerStaffDtoSchema, customerCustomerDtoSchema)),
  'POST /v1/customers': created(customer),
  'GET /v1/customers/[id]': ok(customer),
  'PATCH /v1/customers/[id]': ok(customer),
  'DELETE /v1/customers/[id]': noContent,
  'POST /v1/customers/[id]/restore': ok(customer),

  // --- Prefixe --------------------------------------------------------------------------
  'GET /v1/prefixes': ok(page(prefixStaffDtoSchema, prefixCustomerDtoSchema)),
  'POST /v1/prefixes': created(withWarnings(prefix), VPN_NOTE),
  'GET /v1/prefixes/[id]': ok(prefix),
  'PATCH /v1/prefixes/[id]': ok(prefix, 'Version im Body (`version`) oder im Header `If-Match`.'),
  'DELETE /v1/prefixes/[id]': {
    ...noContent,
    note: 'Version im Body (`version`) oder im Header `If-Match`.',
  },
  'POST /v1/prefixes/[id]/restore': ok(one(restoreResultDtoSchema)),
  'GET /v1/prefixes/[id]/children': ok(list(prefixStaffDtoSchema, prefixCustomerDtoSchema)),
  'GET /v1/prefixes/[id]/free': ok(list(freeBlockDtoSchema)),
  'GET /v1/prefixes/[id]/next-free': ok(list(freeBlockDtoSchema)),
  'POST /v1/prefixes/[id]/allocate': created(withWarnings(network), VPN_NOTE),
  'POST /v1/prefixes/[id]/split': ok(one(splitResultDtoSchema)),
  'GET /v1/prefixes/[id]/usage': ok(one(usageDtoSchema)),

  // --- Netze ----------------------------------------------------------------------------
  'POST /v1/networks': created(withWarnings(network), VPN_NOTE),
  'GET /v1/networks/[id]': ok(network),
  'PUT /v1/networks/[id]/settings': ok(
    network,
    'Vollständiger Zielzustand. Ändert sich die Gateway-Liste, sind das Recht ' +
      '`network.gateways` und eine höchstens 15 Minuten alte Anmeldung nötig (nicht per API-Token).',
  ),
  'POST /v1/networks/[id]/settings/preview': ok(one(editNetworkPreviewDtoSchema)),

  // --- Adressen -------------------------------------------------------------------------
  'GET /v1/networks/[id]/addresses': ok(
    {
      kind: 'oneOf',
      variants: [
        page(addressStaffDtoSchema, addressCustomerDtoSchema),
        object({
          rows: list(
            addressViewRowSchema(addressStaffDtoSchema),
            addressViewRowSchema(addressCustomerDtoSchema),
          ),
          nextCursor: one(z.string().nullable()),
        }),
      ],
    },
    '`view=list` (Standard): Seite belegter Adressen. `view=table`: Zeilen inklusive freier ' +
      'Abschnitte und DHCP-Bereiche.',
  ),
  'POST /v1/networks/[id]/addresses': created(address),
  'GET /v1/networks/[id]/addresses/next-free': ok(object({ addresses: list(z.string()) })),
  'POST /v1/networks/[id]/addresses/allocate': ok(
    object({ items: list(addressStaffDtoSchema, addressCustomerDtoSchema) }),
  ),
  'GET /v1/addresses': ok(page(addressStaffDtoSchema, addressCustomerDtoSchema)),
  'GET /v1/addresses/[id]': ok(address),
  'PATCH /v1/addresses/[id]': ok(
    address,
    'Gateway-Zeilen sind über diesen Endpunkt nie änderbar (409 `gateway_protected`). ' +
      'Kunden können Adressen mit Status `dhcp` nicht ändern (409 `address_in_dhcp_range`).',
  ),
  'DELETE /v1/addresses/[id]': noContent,
  'POST /v1/addresses/bulk': ok(one(bulkResultDtoSchema)),

  // --- Zuweisungen ----------------------------------------------------------------------
  'PUT /v1/prefixes/[id]/assignment': ok(prefix),
  'DELETE /v1/prefixes/[id]/assignment': ok(prefix),
  'PUT /v1/addresses/[id]/assignment': ok(address),
  'DELETE /v1/addresses/[id]/assignment': ok(address),
  'GET /v1/customers/[id]/assignments': ok(
    page(assignmentStaffDtoSchema, assignmentCustomerDtoSchema),
  ),
  'GET /v1/assignments/history': ok(list(assignmentStaffDtoSchema)),

  // --- Audit ----------------------------------------------------------------------------
  'GET /v1/audit': ok(page(auditStaffDtoSchema)),
  'GET /v1/prefixes/[id]/history': ok(history),
  'GET /v1/networks/[id]/history': ok(history),
  'GET /v1/addresses/[id]/history': ok(history),
  'GET /v1/customers/[id]/history': ok(history),

  // --- Benutzer und Rollen --------------------------------------------------------------
  'GET /v1/me': ok(one(meDtoSchema)),
  'GET /v1/users': ok(page(userStaffDtoSchema)),
  'POST /v1/users': created(object({ user, inviteLink })),
  'GET /v1/users/[id]': ok(user),
  'PATCH /v1/users/[id]': ok(user),
  'DELETE /v1/users/[id]': noContent,
  'PUT /v1/users/[id]/roles': ok(user),
  'GET /v1/customers/[id]/users': ok(page(userStaffDtoSchema, userCustomerDtoSchema)),
  'POST /v1/customers/[id]/users': created(
    object({ user: one(userStaffDtoSchema, userCustomerDtoSchema), inviteLink }),
  ),

  // --- Suche und Statistik --------------------------------------------------------------
  'GET /v1/search': ok(one(searchResultDtoSchema)),
  'GET /v1/stats/overview': ok(one(statsOverviewDtoSchema)),
  'GET /v1/stats/sites/[id]': ok(one(scopedStatsDtoSchema)),
  'GET /v1/stats/customers/[id]': ok(one(scopedStatsDtoSchema)),

  // --- Import/Export --------------------------------------------------------------------
  'GET /v1/export/[id]': {
    contentType: 'text/csv',
    description: 'CSV-Datei (UTF-8, als Download).',
  },
  'POST /v1/import/[id]': {
    ...created(one(importJobDtoSchema)),
    multipart: { fields: importOptionsSchema, file: 'file' },
    note: 'Upload als `multipart/form-data`; der Probelauf schreibt noch keine Fachdaten.',
  },
  'GET /v1/import/[id]': ok(one(importJobDtoSchema)),
  'POST /v1/import/[id]/commit': ok(one(importJobDtoSchema)),

  // --- VPN ------------------------------------------------------------------------------
  'GET /v1/vpn/pools': ok(list(vpnPoolDtoSchema)),
  'POST /v1/vpn/pools': created(pool),
  'PATCH /v1/vpn/pools/[id]': ok(pool),
  'DELETE /v1/vpn/pools/[id]': noContent,
  'GET /v1/vpn/tunnels': ok(page(vpnTunnelDtoSchema)),
  'POST /v1/vpn/tunnels': created(
    tunnel,
    'Neue Überschneidungen führen zu 409 `vpn_overlap`, solange sie nicht mit ' +
      '`overrideConflicts.reason` bewusst akzeptiert werden.',
  ),
  'GET /v1/vpn/tunnels/[id]': ok(tunnel),
  'PUT /v1/vpn/tunnels/[id]': ok(tunnel, 'Version im Body (`version`) oder im Header `If-Match`.'),
  'DELETE /v1/vpn/tunnels/[id]': {
    ...noContent,
    note: 'Version im Body (`version`) oder im Header `If-Match`.',
  },
  'GET /v1/vpn/conflicts': ok(list(vpnConflictDtoSchema)),

  // --- Meta -----------------------------------------------------------------------------
  'GET /v1/openapi.json': { description: 'OpenAPI-3.1-Dokument dieser API.' },

  // --- Health ---------------------------------------------------------------------------
  'GET /health/live': ok(one(healthLiveSchema)),
  'GET /health/ready': { body: one(healthReadySchema), alsoStatus: [503] },

  // --- Auth -----------------------------------------------------------------------------
  'POST /auth/logout': {
    ...noContent,
    note: 'Mit `Accept: text/html` antwortet der Endpunkt mit 303 auf die Login-Seite.',
  },
  'GET /auth/entra/start': redirect('Weiterleitung zu Microsoft (bzw. zur Login-Seite, wenn aus).'),
  'GET /auth/entra/callback': redirect('Weiterleitung in die Anwendung nach dem OIDC-Login.'),

  // --- Web-Updater ----------------------------------------------------------------------
  'GET /admin/system/version': ok(
    one(
      updateOverviewDtoSchema.pick({
        installedVersion: true,
        channel: true,
        updaterReachable: true,
        busy: true,
      }),
    ),
  ),
  'GET /admin/system/updates': ok(
    object({ overview: one(updateOverviewDtoSchema), jobs: list(jobSummarySchema) }),
  ),
  'POST /admin/system/updates': accepted(one(jobAcceptedResponseSchema)),
  'GET /admin/system/updates/jobs/[id]/stream': {
    contentType: 'text/event-stream',
    description: 'Server-Sent Events mit den Journal-Einträgen des Jobs (`Last-Event-ID`).',
  },
  'GET /admin/system/backups': ok(list(backupMetaSchema)),
  'POST /admin/system/backups': accepted(one(jobAcceptedResponseSchema)),
  'POST /admin/system/rollback': accepted(one(jobAcceptedResponseSchema)),

  // --- Entwicklung ----------------------------------------------------------------------
  'GET /dev/login': redirect('Setzt den Dev-Akteur und leitet weiter (nur `IPAM_DEV_AUTH=1`).'),
};
