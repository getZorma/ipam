import 'server-only';
import { PreconditionFailedError, PreconditionRequiredError } from '../../errors';

/**
 * Version aus Body oder `If-Match` (A §3.7). Beide gesetzt und verschieden ⇒ 412,
 * keine Angabe ⇒ 428.
 */
export function resolveVersion(bodyVersion: number | undefined, ifMatch: number | null): number {
  if (bodyVersion !== undefined && ifMatch !== null && bodyVersion !== ifMatch) {
    throw new PreconditionFailedError({ detail: 'version und If-Match widersprechen sich' });
  }
  const version = bodyVersion ?? ifMatch;
  if (version === null) throw new PreconditionRequiredError();
  return version;
}
