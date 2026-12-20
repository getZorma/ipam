/**
 * Request-Metadaten: Request-ID und Client-IP. Die IP stammt ausschließlich aus dem
 * `X-Forwarded-For` des eigenen Proxys (`TRUST_PROXY_HOPS`, Plan B §1.7).
 * Grundfassung aus AP-00; Besitzer AP-B1.
 */
import 'server-only';
import { randomUUID } from 'node:crypto';
import { headers } from 'next/headers';
import { getEnv } from '../config/env';
import type { RequestMeta } from '../contracts/auth';

export const REQUEST_ID_HEADER = 'x-request-id';

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,64}$/;

/** Client-IP aus `X-Forwarded-For`: der n-te Eintrag von rechts bei n vertrauenswürdigen Proxys. */
export function clientIpFromForwardedFor(
  forwardedFor: string | null,
  trustedHops: number,
): string | null {
  if (!forwardedFor || trustedHops < 1) return null;
  const parts = forwardedFor
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  return parts.at(-trustedHops) ?? null;
}

export function requestMetaFromHeaders(source: Headers): RequestMeta {
  const incomingId = source.get(REQUEST_ID_HEADER);
  return {
    requestId: incomingId && REQUEST_ID_PATTERN.test(incomingId) ? incomingId : randomUUID(),
    ip: clientIpFromForwardedFor(source.get('x-forwarded-for'), getEnv().TRUST_PROXY_HOPS),
    userAgent: source.get('user-agent')?.slice(0, 255) ?? null,
  };
}

/** Für Server Components und Server Actions (liest `next/headers`). */
export async function getRequestMeta(): Promise<RequestMeta> {
  return requestMetaFromHeaders(await headers());
}
