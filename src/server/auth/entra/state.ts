/**
 * Inhalt des kurzlebigen State-Cookies (B §1.2): state, nonce und PKCE-Verifier plus Modus.
 * Verschlüsselt und an den Zweck gebunden (AAD), damit der Browser nichts lesen oder ändern kann.
 */
import 'server-only';
import { z } from 'zod';
import { secretBox } from '../secret-box';
import { OIDC_STATE_MAX_AGE_SECONDS } from './cookies';

const AAD = 'oidc-state:entra';

export const oidcStateSchema = z.object({
  state: z.string().min(16),
  nonce: z.string().min(16),
  verifier: z.string().min(43),
  returnTo: z.string().max(2048).nullable(),
  /** login = normale Anmeldung · reauth = Step-up · link = Verknüpfung aus eingeloggter Session */
  mode: z.enum(['login', 'reauth', 'link']),
  /** Nur `link`: Benutzer, der die Verknüpfung gestartet hat. */
  linkUserId: z.number().int().positive().nullable(),
  /** Start des Flows (ms) – Ablauf nach 10 min und Prüfung von `auth_time` beim Step-up. */
  startedAt: z.number().int(),
});
export type OidcState = z.infer<typeof oidcStateSchema>;

export function sealState(state: OidcState): string {
  const { ciphertext, keyVersion } = secretBox.encrypt(JSON.stringify(state), AAD);
  return `${keyVersion}.${ciphertext}`;
}

/** `null` bei fehlendem, manipuliertem oder abgelaufenem Cookie. */
export function openState(value: string | undefined, now = Date.now()): OidcState | null {
  if (!value) return null;
  const dot = value.indexOf('.');
  const keyVersion = Number(value.slice(0, dot));
  if (dot < 1 || !Number.isSafeInteger(keyVersion)) return null;
  try {
    const parsed = oidcStateSchema.safeParse(
      JSON.parse(secretBox.decrypt(value.slice(dot + 1), AAD, keyVersion)),
    );
    if (!parsed.success) return null;
    const age = now - parsed.data.startedAt;
    if (age < -60_000 || age > OIDC_STATE_MAX_AGE_SECONDS * 1000) return null;
    return parsed.data;
  } catch {
    return null;
  }
}
