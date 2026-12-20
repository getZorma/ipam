/**
 * Gemeinsame Typen der Adresspflege (AP-12). `AddressTable` & Co. sind reine Komponenten:
 * Sie erhalten DTOs, `capabilities` und Callbacks (Server Actions der jeweiligen Seite).
 * Betreiber-Seite und Portal reichen unterschiedliche Actions an dieselben Komponenten.
 */
import type {
  AddressCustomerDto,
  AddressStaffDto,
  AddressView,
  BulkResultDto,
} from '@/server/contracts/addresses';
import type { AuditCustomerDto, AuditStaffDto } from '@/server/contracts/audit';
import type { AddressStatus } from '@/server/contracts/enums';
import type { ActionResult } from '@/server/contracts/problem';

export type AnyAddressDto = AddressStaffDto | AddressCustomerDto;
export type AnyAddressView = AddressView<AnyAddressDto>;

/** Ergebnis einer Server Action der UI (Wert verpackt, damit auch `null` ein Erfolg sein kann). */
export type Outcome<T> = ActionResult<{ value: T }>;

export const isStaffAddress = (address: AnyAddressDto): address is AddressStaffDto =>
  'staffLocked' in address;

/** Änderbare Felder einer Adresse (Obermenge für Betreiber und Kunden). */
export interface AddressFields {
  status?: Exclude<AddressStatus, 'gateway'>;
  hostname?: string | null;
  description?: string | null;
  mac?: string | null;
  staffLocked?: boolean;
  internalNote?: string | null;
}

export type BulkInput =
  { action: 'update'; ids: number[]; patch: AddressFields } | { action: 'release'; ids: number[] };

/** Callbacks der Adresspflege. Fehlende Callbacks blenden die zugehörige Bedienung aus. */
export interface AddressCallbacks {
  update?: (
    input: { id: number; version: number } & AddressFields,
  ) => Promise<Outcome<AnyAddressDto>>;
  release?: (input: { id: number; version: number }) => Promise<Outcome<null>>;
  bulk?: (input: BulkInput) => Promise<Outcome<BulkResultDto>>;
  create?: (
    input: { networkId: number; address: string } & AddressFields,
  ) => Promise<Outcome<AnyAddressDto>>;
  allocate?: (
    input: { networkId: number; count: number } & AddressFields,
  ) => Promise<Outcome<AnyAddressDto[]>>;
  nextFree?: (input: { networkId: number; count: number }) => Promise<Outcome<string[]>>;
  /** Verlauf einer Adresse für die Seitenleiste (neueste Einträge zuerst). */
  history?: (input: { id: number }) => Promise<Outcome<(AuditStaffDto | AuditCustomerDto)[]>>;
}

/** Felder, die ein Akteur ändern darf, als Menge. */
export const editableSet = (fields: readonly string[]): ReadonlySet<string> => new Set(fields);
