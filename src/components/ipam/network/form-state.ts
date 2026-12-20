/**
 * Formularzustand von „Netz bearbeiten“ / „Netz anlegen“: Eingabewerte als Strings, Umwandlung
 * von und zu den Vertrags-DTOs und Prüfung mit denselben Zod-Schemata wie am Server.
 */
import {
  type CreateNetworkInput,
  type EditNetworkInput,
  type NetworkStaffDto,
  createNetworkInputSchema,
  editNetworkInputSchema,
} from '@/server/contracts/networks';
import type { DhcpMode, GatewayRole, PrefixStatus } from '@/server/contracts/enums';
import type { FieldIssue } from '@/server/contracts/problem';

export interface GatewayFormRow {
  /** Stabiler Schlüssel für die Listenanzeige (kein Serververtrag). */
  key: string;
  address: string;
  role: GatewayRole;
  groupNo: string;
  priority: string;
  device: string;
  isDefaultRoute: boolean;
  note: string;
}

export interface DhcpRangeFormRow {
  key: string;
  start: string;
  end: string;
  description: string;
}

export interface NetworkFormValues {
  cidr: string;
  name: string;
  description: string;
  siteId: string;
  vlanId: string;
  status: PrefixStatus;
  internalNote: string;
  dnsDomain: string;
  /** Ein Server je Zeile (Komma oder Leerraum trennt ebenfalls). */
  dnsServers: string;
  dhcpMode: DhcpMode;
  dhcpNote: string;
  dhcpRanges: DhcpRangeFormRow[];
  gateways: GatewayFormRow[];
}

let counter = 0;
export const newKey = () => `row-${++counter}`;

export const emptyGatewayRow = (): GatewayFormRow => ({
  key: newKey(),
  address: '',
  role: 'primary',
  groupNo: '',
  priority: '',
  device: '',
  isDefaultRoute: false,
  note: '',
});

export const emptyDhcpRow = (): DhcpRangeFormRow => ({
  key: newKey(),
  start: '',
  end: '',
  description: '',
});

export const emptyNetworkValues = (
  defaults: Partial<NetworkFormValues> = {},
): NetworkFormValues => ({
  cidr: '',
  name: '',
  description: '',
  siteId: '',
  vlanId: '',
  status: 'active',
  internalNote: '',
  dnsDomain: '',
  dnsServers: '',
  dhcpMode: 'none',
  dhcpNote: '',
  dhcpRanges: [],
  gateways: [],
  ...defaults,
});

export function valuesFromNetwork(network: NetworkStaffDto): NetworkFormValues {
  return {
    cidr: network.prefix.cidr,
    name: network.prefix.name ?? '',
    description: network.prefix.description ?? '',
    siteId: network.prefix.site ? String(network.prefix.site.id) : '',
    vlanId: network.vlan ? String(network.vlan.id) : '',
    status: network.prefix.status,
    internalNote: network.prefix.internalNote ?? '',
    dnsDomain: network.dnsDomain ?? '',
    dnsServers: network.dnsServers.join('\n'),
    dhcpMode: network.dhcpMode,
    dhcpNote: network.dhcpNote ?? '',
    dhcpRanges: network.dhcpRanges.map((range) => ({
      key: newKey(),
      start: range.start,
      end: range.end,
      description: range.description ?? '',
    })),
    gateways: network.gateways.map((gateway) => ({
      key: newKey(),
      address: gateway.address,
      role: gateway.role,
      groupNo: gateway.groupNo === null ? '' : String(gateway.groupNo),
      priority: gateway.priority === null ? '' : String(gateway.priority),
      device: gateway.device ?? '',
      isDefaultRoute: gateway.isDefaultRoute,
      note: gateway.note ?? '',
    })),
  };
}

const toNumberOrNull = (value: string): number | null => {
  const trimmed = value.trim();
  if (trimmed === '') return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
};

const splitList = (value: string): string[] =>
  value
    .split(/[\s,;]+/)
    .map((item) => item.trim())
    .filter(Boolean);

/** Einstellungen + Basisfelder als Eingabe der Server-Schemata (noch ungeprüft). */
export function toRawInput(values: NetworkFormValues) {
  return {
    name: values.name,
    description: values.description,
    siteId: values.siteId === '' ? null : Number(values.siteId),
    status: values.status,
    internalNote: values.internalNote,
    settings: {
      vlanId: values.vlanId === '' ? null : Number(values.vlanId),
      dnsDomain: values.dnsDomain,
      dnsServers: splitList(values.dnsServers),
      dhcpMode: values.dhcpMode,
      dhcpNote: values.dhcpNote,
      dhcpRanges: values.dhcpRanges.map((range) => ({
        start: range.start,
        end: range.end,
        description: range.description,
      })),
      gateways: values.gateways.map((gateway) => ({
        address: gateway.address,
        role: gateway.role,
        groupNo: toNumberOrNull(gateway.groupNo),
        priority: toNumberOrNull(gateway.priority),
        device: gateway.device,
        isDefaultRoute: gateway.isDefaultRoute,
        note: gateway.note,
      })),
    },
  };
}

export type FormIssues = FieldIssue[];

type Parsed<T> = { ok: true; data: T } | { ok: false; issues: FormIssues };

const issuesOf = (error: {
  issues: readonly { path: PropertyKey[]; code: string; message: string }[];
}): FormIssues =>
  error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    code: issue.code === 'custom' ? issue.message : issue.code,
    message: issue.message,
  }));

export interface EditExtras {
  version: number;
  reason: string;
  removedGatewayMode: 'reserve' | 'release';
  confirmTakeover: string[];
}

export function parseEditInput(
  values: NetworkFormValues,
  extras: EditExtras,
): Parsed<EditNetworkInput> {
  const parsed = editNetworkInputSchema.safeParse({ ...toRawInput(values), ...extras });
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, issues: issuesOf(parsed.error) };
}

export function parseCreateInput(
  values: NetworkFormValues,
  reason: string,
): Parsed<CreateNetworkInput> {
  const raw = {
    ...toRawInput(values),
    cidr: values.cidr,
    ...(reason.trim() ? { reason } : {}),
  };
  const parsed = createNetworkInputSchema.safeParse(raw);
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, issues: issuesOf(parsed.error) };
}

/** `settings.gateways.2.address` → `{ list: 'gateways', index: 2, field: 'address' }` */
export function parseIssuePath(
  path: string,
): { list: string; index: number; field: string } | null {
  const match = /^settings\.(gateways|dhcpRanges)\.(\d+)\.(\w+)$/.exec(path);
  return match ? { list: match[1]!, index: Number(match[2]), field: match[3]! } : null;
}

/** Fehler je Gateway-/DHCP-Zeile: `errors.gateways[index][field] = code`. */
export function rowErrors(
  issues: readonly FieldIssue[],
  list: 'gateways' | 'dhcpRanges',
): Record<number, Record<string, string>> {
  const result: Record<number, Record<string, string>> = {};
  for (const issue of issues) {
    const parsed = parseIssuePath(issue.path);
    if (parsed?.list !== list) continue;
    (result[parsed.index] ??= {})[parsed.field] ??= issue.code;
  }
  return result;
}

/** Fehler für Basisfelder: `topErrors.cidr = code` (inkl. `settings.`-Felder ohne Zeilenbezug). */
export function topErrors(issues: readonly FieldIssue[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (const issue of issues) {
    if (parseIssuePath(issue.path)) continue;
    const key = issue.path.replace(/^settings\./, '') || '_form';
    result[key] ??= issue.code;
  }
  return result;
}
