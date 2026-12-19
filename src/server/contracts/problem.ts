/**
 * Fehlervertrag: `application/problem+json` (RFC 9457) für die REST-API und als
 * Fehlerteil von `ActionResult` bei Server Actions.
 */
import { z } from 'zod';

/**
 * Stabile, maschinenlesbare Fehlercodes. Die Oberfläche übersetzt sie über
 * `src/i18n/messages/<locale>/errors.json` (Schlüssel = Code).
 */
export const ERROR_CODES = [
  // 400
  'validation_failed',
  'invalid_cursor',
  // 401
  'unauthenticated',
  'reauth_required',
  'mfa_required',
  // 403
  'forbidden',
  'csrf_failed',
  'token_scope_insufficient',
  // 404
  'not_found',
  // 409 – fachliche Konflikte
  'conflict',
  'version_conflict',
  'duplicate',
  'prefix_overlap',
  'prefix_parent_is_network',
  'prefix_must_be_container',
  'prefix_not_empty',
  'prefix_site_mismatch',
  'prefix_exhausted',
  'split_conflict',
  'network_not_empty',
  'assigned_to_customer',
  'nested_assignment',
  'gateway_protected',
  'gateway_conflict',
  'address_in_use',
  'address_outside_network',
  'address_reserved',
  'address_in_dhcp_range',
  'staff_locked',
  'invalid_role_scope',
  'last_superadmin',
  'managed_by_entra',
  'vpn_overlap',
  'import_not_committable',
  'update_in_progress',
  // 412 / 428
  'precondition_failed',
  'precondition_required',
  // 413 / 429
  'payload_too_large',
  'rate_limited',
  // 5xx
  'maintenance',
  'not_implemented',
  'upstream_unavailable',
  'internal',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export const fieldIssueSchema = z.object({
  /** Pfad im Eingabeobjekt, z. B. `gateways.0.address`. */
  path: z.string(),
  /** Maschinenlesbar, z. B. `invalid_ip_address`, `too_small`. */
  code: z.string(),
  message: z.string(),
});
export type FieldIssue = z.infer<typeof fieldIssueSchema>;

export const problemDetailsSchema = z.object({
  /** `urn:zorma-ipam:problem:<code>` */
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  code: z.enum(ERROR_CODES),
  detail: z.string().optional(),
  /** Request-ID (auch im Audit-Log und in den Server-Logs). */
  instance: z.string().optional(),
  /** Nur bei `validation_failed`. */
  errors: z.array(fieldIssueSchema).optional(),
  /** Fachliche Zusatzdaten, z. B. Konfliktliste bei `gateway_conflict`. */
  details: z.record(z.string(), z.unknown()).optional(),
});
export type ProblemDetails = z.infer<typeof problemDetailsSchema>;

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';
export const problemType = (code: ErrorCode) => `urn:zorma-ipam:problem:${code}`;

/** Ergebnis jeder Server Action (`authedAction`): Fehler werden nie geworfen. */
export type ActionResult<T> = { ok: true; data: T } | { ok: false; error: ProblemDetails };
