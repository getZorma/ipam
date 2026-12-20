/**
 * Formularlogik der Adresspflege: Eingabewerte als Strings, Prüfung mit denselben Zod-Schemata
 * wie am Server (`addressSchemasFor`) und Abbildung der Fehler auf Felder.
 */
import type { z } from 'zod';
import { addressSchemasFor } from '@/server/contracts/addresses';
import type { FieldIssue } from '@/server/contracts/problem';
import type { UserType } from '@/server/contracts/enums';
import type { AddressFields, AnyAddressDto } from './types';
import { isStaffAddress } from './types';

export interface AddressFormValues {
  address: string;
  status: 'reserved' | 'assigned' | 'dhcp';
  hostname: string;
  description: string;
  mac: string;
  staffLocked: boolean;
  internalNote: string;
}

export const emptyAddressForm = (address = ''): AddressFormValues => ({
  address,
  status: 'assigned',
  hostname: '',
  description: '',
  mac: '',
  staffLocked: false,
  internalNote: '',
});

export function formFromAddress(address: AnyAddressDto): AddressFormValues {
  const status = address.status === 'gateway' ? 'assigned' : address.status;
  return {
    address: address.address,
    status,
    hostname: address.hostname ?? '',
    description: address.description ?? '',
    mac: address.mac ?? '',
    staffLocked: isStaffAddress(address) ? address.staffLocked : false,
    internalNote: isStaffAddress(address) ? (address.internalNote ?? '') : '',
  };
}

export type FieldErrors = Record<string, string>;

/**
 * Ablehnungen des Servers, die sich auf die eingegebene Adresse beziehen (Gateway, bereits
 * belegt, außerhalb des Netzes, Netz-/Broadcastadresse, DHCP). Dialoge zeigen sie am Adressfeld
 * statt nur als flüchtige Meldung.
 */
export const ADDRESS_PROBLEM_CODES: readonly string[] = [
  'gateway_protected',
  'address_in_use',
  'address_outside_network',
  'address_reserved',
  'address_in_dhcp_range',
];

/** Zod-Fehler bzw. `ProblemDetails.errors` → `{ feld: code }` (erster Fehler je Feld gewinnt). */
export function fieldErrorsFromIssues(issues: readonly FieldIssue[]): FieldErrors {
  const result: FieldErrors = {};
  for (const issue of issues) {
    const key = issue.path || '_form';
    result[key] ??=
      issue.code === 'custom' || issue.code === 'invalid_ip_address' ? issue.message : issue.code;
  }
  return result;
}

function zodIssues(error: z.ZodError): FieldIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.join('.'),
    code: issue.code === 'custom' ? issue.message : issue.code,
    message: issue.message,
  }));
}

/** Felder, die beim Anlegen/Ändern gesendet werden (Betreiber: alle, Kunde: eingeschränkt). */
function fieldsFor(values: AddressFormValues, userType: UserType): Record<string, unknown> {
  const base = {
    status: values.status,
    hostname: values.hostname,
    description: values.description,
    mac: values.mac,
  };
  return userType === 'staff'
    ? { ...base, staffLocked: values.staffLocked, internalNote: values.internalNote }
    : base;
}

type Parsed<T> = { ok: true; data: T } | { ok: false; errors: FieldErrors };

const fail = (error: z.ZodError): { ok: false; errors: FieldErrors } => ({
  ok: false,
  errors: fieldErrorsFromIssues(zodIssues(error)),
});

/** Prüft die Eingaben für „Adresse anlegen“. */
export function parseCreateForm(
  values: AddressFormValues,
  userType: UserType,
): Parsed<{ address: string } & AddressFields> {
  const schema = addressSchemasFor(userType).create;
  const parsed = schema.safeParse({ address: values.address, ...fieldsFor(values, userType) });
  if (!parsed.success) return fail(parsed.error);
  return { ok: true, data: parsed.data as { address: string } & AddressFields };
}

/** Prüft die Eingaben für „Adresse ändern“ (nur `editable`-Felder, Version bleibt beim Aufrufer). */
export function parseUpdateForm(
  values: Partial<AddressFormValues>,
  userType: UserType,
  version: number,
): Parsed<AddressFields & { version: number }> {
  const schema = addressSchemasFor(userType).update;
  const parsed = schema.safeParse({ ...values, version });
  if (!parsed.success) return fail(parsed.error);
  return { ok: true, data: parsed.data as AddressFields & { version: number } };
}

/** Prüft die Eingaben für „Nächste freie IP belegen“. */
export function parseAllocateForm(
  values: AddressFormValues,
  count: number,
  userType: UserType,
): Parsed<{ count: number } & AddressFields> {
  const schema = addressSchemasFor(userType).allocate;
  const parsed = schema.safeParse({ count, ...fieldsFor(values, userType) });
  if (!parsed.success) return fail(parsed.error);
  return { ok: true, data: parsed.data as { count: number } & AddressFields };
}

/** Nur die geänderten Felder (Inline-Bearbeitung, Detailansicht). */
export function changedFields(
  before: AddressFormValues,
  after: AddressFormValues,
  editable: ReadonlySet<string>,
): Partial<AddressFormValues> {
  const patch: Partial<AddressFormValues> = {};
  for (const key of [
    'status',
    'hostname',
    'description',
    'mac',
    'staffLocked',
    'internalNote',
  ] as const) {
    if (!editable.has(key) || before[key] === after[key]) continue;
    (patch as Record<string, unknown>)[key] = after[key];
  }
  return patch;
}
