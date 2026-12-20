/**
 * Fehlerklassen (AP-00). Services werfen ausschließlich `AppError`-Unterklassen;
 * `withApi`/`authedAction` wandeln sie in problem+json bzw. `ActionResult` um.
 *
 * Regel aus A §2.4: nicht sichtbar ⇒ `NotFoundError` (404), sichtbar aber nicht erlaubt ⇒
 * `ForbiddenError` (403). So verrät die API fremden Mandanten nicht, dass ein Objekt existiert.
 */
import type { ErrorCode, FieldIssue } from './contracts/problem';

export interface AppErrorOptions {
  /** Menschlich lesbarer Hinweis (Deutsch); landet als `detail` im Problem-Dokument. */
  detail?: string;
  /** Fachliche Zusatzdaten für den Client (keine internen Informationen!). */
  details?: Record<string, unknown>;
  cause?: unknown;
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly detail?: string;
  readonly details?: Record<string, unknown>;

  constructor(code: ErrorCode, status: number, options: AppErrorOptions = {}) {
    super(options.detail ?? code, { cause: options.cause });
    this.name = new.target.name;
    this.code = code;
    this.status = status;
    this.detail = options.detail;
    this.details = options.details;
  }
}

/** 400 – Eingabe entspricht nicht dem Schema. */
export class ValidationError extends AppError {
  readonly issues: FieldIssue[];

  constructor(issues: FieldIssue[], options: AppErrorOptions = {}) {
    super('validation_failed', 400, options);
    this.issues = issues;
  }
}

/** 401 – keine gültige Session / kein gültiges Token. */
export class UnauthenticatedError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super('unauthenticated', 401, options);
  }
}

/** 401 – Aktion verlangt eine frische Anmeldung (`requireRecentAuth`). */
export class ReauthRequiredError extends AppError {
  constructor(maxAgeMinutes: number, options: AppErrorOptions = {}) {
    super('reauth_required', 401, { ...options, details: { ...options.details, maxAgeMinutes } });
  }
}

/** 401 – zweiter Faktor steht aus oder muss erst eingerichtet werden. */
export class MfaRequiredError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super('mfa_required', 401, options);
  }
}

/** 403 – sichtbar, aber nicht erlaubt. */
export class ForbiddenError extends AppError {
  constructor(
    options: AppErrorOptions & {
      code?: 'forbidden' | 'csrf_failed' | 'token_scope_insufficient';
    } = {},
  ) {
    super(options.code ?? 'forbidden', 403, options);
  }
}

/** 404 – nicht vorhanden oder für den Akteur nicht sichtbar. */
export class NotFoundError extends AppError {
  constructor(entity?: string, options: AppErrorOptions = {}) {
    super('not_found', 404, {
      ...options,
      details: entity ? { ...options.details, entity } : options.details,
    });
  }
}

/** Codes, die als 409 gemeldet werden. */
export type ConflictCode = Extract<
  ErrorCode,
  | 'conflict'
  | 'version_conflict'
  | 'duplicate'
  | 'prefix_overlap'
  | 'prefix_parent_is_network'
  | 'prefix_must_be_container'
  | 'prefix_not_empty'
  | 'prefix_site_mismatch'
  | 'prefix_exhausted'
  | 'split_conflict'
  | 'network_not_empty'
  | 'assigned_to_customer'
  | 'nested_assignment'
  | 'gateway_protected'
  | 'gateway_conflict'
  | 'address_in_use'
  | 'address_outside_network'
  | 'address_reserved'
  | 'address_in_dhcp_range'
  | 'staff_locked'
  | 'invalid_role_scope'
  | 'last_superadmin'
  | 'managed_by_entra'
  | 'vpn_overlap'
  | 'import_not_committable'
  | 'update_in_progress'
>;

/** 409 – fachlicher Konflikt; `code` benennt ihn genau. */
export class ConflictError extends AppError {
  constructor(code: ConflictCode = 'conflict', options: AppErrorOptions = {}) {
    super(code, 409, options);
  }
}

/** 409 – Objekt wurde zwischenzeitlich geändert (optimistische Sperre). */
export class VersionConflictError extends ConflictError {
  constructor(options: AppErrorOptions = {}) {
    super('version_conflict', options);
  }
}

/**
 * 409 – Schreibzugriff auf eine Gateway-Adresse außerhalb von „Netz bearbeiten“.
 * Gilt unabhängig von der Rolle, auch für Superadmin (A §2.3 Ebene 3).
 */
export class GatewayProtectedError extends ConflictError {
  constructor(options: AppErrorOptions = {}) {
    super('gateway_protected', options);
  }
}

/** 412 – `If-Match` passt nicht. */
export class PreconditionFailedError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super('precondition_failed', 412, options);
  }
}

/** 428 – `If-Match`/`version` fehlt bei einem versionierten Objekt. */
export class PreconditionRequiredError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super('precondition_required', 428, options);
  }
}

/** 413 – Upload/Body zu groß. */
export class PayloadTooLargeError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super('payload_too_large', 413, options);
  }
}

/** 429 – Rate-Limit. */
export class RateLimitedError extends AppError {
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number, options: AppErrorOptions = {}) {
    super('rate_limited', 429, {
      ...options,
      details: { ...options.details, retryAfterSeconds },
    });
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** 503 – Wartungsmodus: schreibende Zugriffe sind gesperrt (Update läuft, B §3.4). */
export class MaintenanceError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super('maintenance', 503, options);
  }
}

/** 502 – abhängiger Dienst (Updater, SMTP, Entra) nicht erreichbar. */
export class UpstreamUnavailableError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super('upstream_unavailable', 502, options);
  }
}

/**
 * 501 – Vertrags-Stub aus AP-00, den das genannte Arbeitspaket noch implementieren muss.
 * Die Meldung folgt dem Muster `not implemented: AP-xx (…)`.
 */
export class NotImplementedError extends AppError {
  readonly workPackage: string;

  constructor(workPackage: string, what?: string) {
    super('not_implemented', 501, {
      detail: `not implemented: ${workPackage}${what ? ` (${what})` : ''}`,
    });
    this.workPackage = workPackage;
  }
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}

/**
 * Hilfsfunktion für Vertrags-Stubs: erzeugt ein Objekt, dessen Methoden alle
 * `NotImplementedError` werfen. So existiert jeder Service ab AP-00 mit vollständigem Typ.
 */
export function notImplementedService<T extends object>(workPackage: string, name: string): T {
  return new Proxy({} as T, {
    get(_target, property) {
      if (typeof property === 'symbol' || property === 'then') return undefined;
      return () => {
        throw new NotImplementedError(workPackage, `${name}.${property}`);
      };
    },
  });
}
