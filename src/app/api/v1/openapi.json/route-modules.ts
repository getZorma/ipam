/**
 * Verzeichnis aller Route-Module der API – Grundlage des OpenAPI-Dokuments
 * (`buildOpenApiDocument()` liest aus den Handlern die Eingabeschemata der Wrapper).
 *
 * Schlüssel = Pfad aus `API_ROUTES`. `openapi.test.ts` schlägt fehl, wenn ein Endpunkt der
 * Routentabelle hier fehlt; neue `route.ts`-Dateien also hier eintragen. Der Endpunkt
 * `/v1/openapi.json` selbst kommt in `route.ts` dazu (kein Selbstimport).
 */
import type { RouteModules } from '@/server/openapi/document';
import * as r00 from '@/app/api/admin/system/backups/route';
import * as r01 from '@/app/api/admin/system/rollback/route';
import * as r02 from '@/app/api/admin/system/updates/jobs/[id]/stream/route';
import * as r03 from '@/app/api/admin/system/updates/route';
import * as r04 from '@/app/api/admin/system/version/route';
import * as r05 from '@/app/api/auth/entra/callback/route';
import * as r06 from '@/app/api/auth/entra/start/route';
import * as r07 from '@/app/api/auth/logout/route';
import * as r08 from '@/app/api/dev/login/route';
import * as r09 from '@/app/api/health/live/route';
import * as r10 from '@/app/api/health/ready/route';
import * as r11 from '@/app/api/v1/addresses/[id]/assignment/route';
import * as r12 from '@/app/api/v1/addresses/[id]/history/route';
import * as r13 from '@/app/api/v1/addresses/[id]/route';
import * as r14 from '@/app/api/v1/addresses/bulk/route';
import * as r15 from '@/app/api/v1/addresses/route';
import * as r16 from '@/app/api/v1/assignments/history/route';
import * as r17 from '@/app/api/v1/audit/route';
import * as r18 from '@/app/api/v1/customers/[id]/assignments/route';
import * as r19 from '@/app/api/v1/customers/[id]/history/route';
import * as r20 from '@/app/api/v1/customers/[id]/restore/route';
import * as r21 from '@/app/api/v1/customers/[id]/route';
import * as r22 from '@/app/api/v1/customers/[id]/users/route';
import * as r23 from '@/app/api/v1/customers/route';
import * as r24 from '@/app/api/v1/export/[id]/route';
import * as r25 from '@/app/api/v1/import/[id]/commit/route';
import * as r26 from '@/app/api/v1/import/[id]/route';
import * as r27 from '@/app/api/v1/me/route';
import * as r28 from '@/app/api/v1/networks/[id]/addresses/allocate/route';
import * as r29 from '@/app/api/v1/networks/[id]/addresses/next-free/route';
import * as r30 from '@/app/api/v1/networks/[id]/addresses/route';
import * as r31 from '@/app/api/v1/networks/[id]/history/route';
import * as r32 from '@/app/api/v1/networks/[id]/route';
import * as r33 from '@/app/api/v1/networks/[id]/settings/preview/route';
import * as r34 from '@/app/api/v1/networks/[id]/settings/route';
import * as r35 from '@/app/api/v1/networks/route';
import * as r36 from '@/app/api/v1/prefixes/[id]/allocate/route';
import * as r37 from '@/app/api/v1/prefixes/[id]/assignment/route';
import * as r38 from '@/app/api/v1/prefixes/[id]/children/route';
import * as r39 from '@/app/api/v1/prefixes/[id]/free/route';
import * as r40 from '@/app/api/v1/prefixes/[id]/history/route';
import * as r41 from '@/app/api/v1/prefixes/[id]/next-free/route';
import * as r42 from '@/app/api/v1/prefixes/[id]/restore/route';
import * as r43 from '@/app/api/v1/prefixes/[id]/route';
import * as r44 from '@/app/api/v1/prefixes/[id]/split/route';
import * as r45 from '@/app/api/v1/prefixes/[id]/usage/route';
import * as r46 from '@/app/api/v1/prefixes/route';
import * as r47 from '@/app/api/v1/search/route';
import * as r48 from '@/app/api/v1/sites/[id]/restore/route';
import * as r49 from '@/app/api/v1/sites/[id]/route';
import * as r50 from '@/app/api/v1/sites/route';
import * as r51 from '@/app/api/v1/stats/customers/[id]/route';
import * as r52 from '@/app/api/v1/stats/overview/route';
import * as r53 from '@/app/api/v1/stats/sites/[id]/route';
import * as r54 from '@/app/api/v1/users/[id]/roles/route';
import * as r55 from '@/app/api/v1/users/[id]/route';
import * as r56 from '@/app/api/v1/users/route';
import * as r57 from '@/app/api/v1/vlans/[id]/restore/route';
import * as r58 from '@/app/api/v1/vlans/[id]/route';
import * as r59 from '@/app/api/v1/vlans/route';
import * as r60 from '@/app/api/v1/vpn/conflicts/route';
import * as r61 from '@/app/api/v1/vpn/pools/[id]/route';
import * as r62 from '@/app/api/v1/vpn/pools/route';
import * as r63 from '@/app/api/v1/vpn/tunnels/[id]/route';
import * as r64 from '@/app/api/v1/vpn/tunnels/route';

export const ROUTE_MODULES: RouteModules = {
  '/admin/system/backups': r00,
  '/admin/system/rollback': r01,
  '/admin/system/updates/jobs/[id]/stream': r02,
  '/admin/system/updates': r03,
  '/admin/system/version': r04,
  '/auth/entra/callback': r05,
  '/auth/entra/start': r06,
  '/auth/logout': r07,
  '/dev/login': r08,
  '/health/live': r09,
  '/health/ready': r10,
  '/v1/addresses/[id]/assignment': r11,
  '/v1/addresses/[id]/history': r12,
  '/v1/addresses/[id]': r13,
  '/v1/addresses/bulk': r14,
  '/v1/addresses': r15,
  '/v1/assignments/history': r16,
  '/v1/audit': r17,
  '/v1/customers/[id]/assignments': r18,
  '/v1/customers/[id]/history': r19,
  '/v1/customers/[id]/restore': r20,
  '/v1/customers/[id]': r21,
  '/v1/customers/[id]/users': r22,
  '/v1/customers': r23,
  '/v1/export/[id]': r24,
  '/v1/import/[id]/commit': r25,
  '/v1/import/[id]': r26,
  '/v1/me': r27,
  '/v1/networks/[id]/addresses/allocate': r28,
  '/v1/networks/[id]/addresses/next-free': r29,
  '/v1/networks/[id]/addresses': r30,
  '/v1/networks/[id]/history': r31,
  '/v1/networks/[id]': r32,
  '/v1/networks/[id]/settings/preview': r33,
  '/v1/networks/[id]/settings': r34,
  '/v1/networks': r35,
  '/v1/prefixes/[id]/allocate': r36,
  '/v1/prefixes/[id]/assignment': r37,
  '/v1/prefixes/[id]/children': r38,
  '/v1/prefixes/[id]/free': r39,
  '/v1/prefixes/[id]/history': r40,
  '/v1/prefixes/[id]/next-free': r41,
  '/v1/prefixes/[id]/restore': r42,
  '/v1/prefixes/[id]': r43,
  '/v1/prefixes/[id]/split': r44,
  '/v1/prefixes/[id]/usage': r45,
  '/v1/prefixes': r46,
  '/v1/search': r47,
  '/v1/sites/[id]/restore': r48,
  '/v1/sites/[id]': r49,
  '/v1/sites': r50,
  '/v1/stats/customers/[id]': r51,
  '/v1/stats/overview': r52,
  '/v1/stats/sites/[id]': r53,
  '/v1/users/[id]/roles': r54,
  '/v1/users/[id]': r55,
  '/v1/users': r56,
  '/v1/vlans/[id]/restore': r57,
  '/v1/vlans/[id]': r58,
  '/v1/vlans': r59,
  '/v1/vpn/conflicts': r60,
  '/v1/vpn/pools/[id]': r61,
  '/v1/vpn/pools': r62,
  '/v1/vpn/tunnels/[id]': r63,
  '/v1/vpn/tunnels': r64,
};
