/** Fehler → `application/problem+json` (RFC 9457). Keine Stacktraces an Clients (Plan B §4.1). */
import 'server-only';
import { z } from 'zod';
import {
  type ErrorCode,
  type FieldIssue,
  PROBLEM_CONTENT_TYPE,
  type ProblemDetails,
  problemType,
} from '../contracts/problem';
import { mapDbError } from '../db/errors';
import { AppError, RateLimitedError, ValidationError } from '../errors';
import { logger } from '../log';
import { REQUEST_ID_HEADER } from './request-meta';

const TITLES: Partial<Record<ErrorCode, string>> = {
  validation_failed: 'Eingabe ungültig',
  unauthenticated: 'Nicht angemeldet',
  reauth_required: 'Erneute Anmeldung erforderlich',
  mfa_required: 'Zweiter Faktor erforderlich',
  forbidden: 'Nicht erlaubt',
  csrf_failed: 'Anfrage abgelehnt',
  not_found: 'Nicht gefunden',
  version_conflict: 'Zwischenzeitlich geändert',
  gateway_protected: 'Gateway-Adressen sind nur über „Netz bearbeiten“ änderbar',
  rate_limited: 'Zu viele Anfragen',
  maintenance: 'Wartungsmodus',
  not_implemented: 'Noch nicht implementiert',
  internal: 'Interner Fehler',
};

export function zodIssues(error: z.ZodError): FieldIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    code: issue.code === 'custom' ? issue.message : issue.code,
    message: issue.message,
  }));
}

/** Validiert mit einem Zod-Schema und wirft `ValidationError` (400) mit Feldliste. */
export function parseOrThrow<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new ValidationError(zodIssues(result.error));
  return result.data;
}

/** Beliebigen Fehler in ein Problem-Dokument wandeln; Unbekanntes wird geloggt und zu `internal`. */
export function toProblem(error: unknown, requestId?: string): ProblemDetails {
  const appError =
    error instanceof AppError
      ? error
      : error instanceof z.ZodError
        ? new ValidationError(zodIssues(error))
        : mapDbError(error);

  if (!appError) {
    logger.error({ err: error, requestId }, 'unbehandelter Fehler');
    return {
      type: problemType('internal'),
      title: TITLES.internal!,
      status: 500,
      code: 'internal',
      instance: requestId,
    };
  }
  return {
    type: problemType(appError.code),
    title: TITLES[appError.code] ?? 'Konflikt',
    status: appError.status,
    code: appError.code,
    detail: appError.detail,
    instance: requestId,
    errors: appError instanceof ValidationError ? appError.issues : undefined,
    details: appError.details,
  };
}

export function problemResponse(error: unknown, requestId?: string): Response {
  const problem = toProblem(error, requestId);
  const headers = new Headers({
    'content-type': PROBLEM_CONTENT_TYPE,
    'cache-control': 'no-store',
  });
  if (requestId) headers.set(REQUEST_ID_HEADER, requestId);
  if (error instanceof RateLimitedError) {
    headers.set('retry-after', String(error.retryAfterSeconds));
  }
  return new Response(JSON.stringify(problem), { status: problem.status, headers });
}
