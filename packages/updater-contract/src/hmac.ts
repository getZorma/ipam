/**
 * Authentifizierung App → Updater (Plan B §3.7): gemeinsames Secret `ipam_updater_token`,
 * HMAC-SHA256 über Zeitstempel + Nonce + Methode + Pfad + Body-Hash; Toleranz ±60 s,
 * Nonce-Cache gegen Replay (im Updater).
 *
 * Diese Datei ist die einzige Implementierung der Signatur – Client (Web-App, B8) und
 * Server (Updater, B6) verwenden beide `signRequest`/`verifyRequest`.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const HMAC_HEADER_TIMESTAMP = 'x-ipam-timestamp';
export const HMAC_HEADER_NONCE = 'x-ipam-nonce';
export const HMAC_HEADER_SIGNATURE = 'x-ipam-signature';
export const HMAC_SCHEME = 'v1';
export const HMAC_MAX_SKEW_SECONDS = 60;

export interface SignableRequest {
  /** HTTP-Methode in Großbuchstaben. */
  method: string;
  /** Pfad inkl. Query, z. B. `/v1/jobs/upd-…/events?since=12`. */
  path: string;
  /** Roher Body; leer bei GET. */
  body: string | Uint8Array;
}

/** Als Typ-Alias (nicht Interface), damit das Objekt direkt als Header-Record verwendbar ist. */
export type SignatureHeaders = {
  [HMAC_HEADER_TIMESTAMP]: string;
  [HMAC_HEADER_NONCE]: string;
  [HMAC_HEADER_SIGNATURE]: string;
};

/** Kanonische Zeichenkette, über die signiert wird. */
export function canonicalRequestString(
  request: SignableRequest,
  timestamp: string,
  nonce: string,
): string {
  const bodyHash = createHash('sha256').update(request.body).digest('hex');
  return [HMAC_SCHEME, timestamp, nonce, request.method.toUpperCase(), request.path, bodyHash].join(
    '\n',
  );
}

function computeSignature(secret: string, canonical: string): string {
  return createHmac('sha256', secret).update(canonical).digest('hex');
}

export function signRequest(
  secret: string,
  request: SignableRequest,
  options: { now?: Date; nonce?: string } = {},
): SignatureHeaders {
  const timestamp = String(Math.floor((options.now ?? new Date()).getTime() / 1000));
  const nonce = options.nonce ?? randomBytes(16).toString('base64url');
  return {
    [HMAC_HEADER_TIMESTAMP]: timestamp,
    [HMAC_HEADER_NONCE]: nonce,
    [HMAC_HEADER_SIGNATURE]: computeSignature(
      secret,
      canonicalRequestString(request, timestamp, nonce),
    ),
  };
}

export type VerifyResult =
  | { ok: true; nonce: string; timestamp: number }
  | { ok: false; reason: 'missing_headers' | 'timestamp_skew' | 'bad_signature' };

/**
 * Prüft Zeitfenster und Signatur. Den Replay-Schutz (Nonce nur einmal innerhalb des Fensters)
 * übernimmt der Aufrufer mit dem zurückgegebenen `nonce`.
 */
export function verifyRequest(
  secret: string,
  request: SignableRequest,
  headers: Partial<Record<string, string | undefined>>,
  options: { now?: Date } = {},
): VerifyResult {
  const timestamp = headers[HMAC_HEADER_TIMESTAMP];
  const nonce = headers[HMAC_HEADER_NONCE];
  const signature = headers[HMAC_HEADER_SIGNATURE];
  if (!timestamp || !nonce || !signature || !/^\d{1,12}$/.test(timestamp)) {
    return { ok: false, reason: 'missing_headers' };
  }
  const nowSeconds = Math.floor((options.now ?? new Date()).getTime() / 1000);
  if (Math.abs(nowSeconds - Number(timestamp)) > HMAC_MAX_SKEW_SECONDS) {
    return { ok: false, reason: 'timestamp_skew' };
  }
  const expected = Buffer.from(
    computeSignature(secret, canonicalRequestString(request, timestamp, nonce)),
    'hex',
  );
  const actual = /^[a-f0-9]{64}$/.test(signature) ? Buffer.from(signature, 'hex') : Buffer.alloc(0);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return { ok: false, reason: 'bad_signature' };
  }
  return { ok: true, nonce, timestamp: Number(timestamp) };
}
