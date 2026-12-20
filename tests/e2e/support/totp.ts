/** TOTP nach RFC 6238 (SHA-1, 6 Stellen, 30 s) – wie eine Authenticator-App. */
import { createHmac } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_MS = 30_000;

function base32Decode(secret: string): Buffer {
  let bits = '';
  for (const char of secret.replace(/[\s=-]/g, '').toUpperCase()) {
    const index = ALPHABET.indexOf(char);
    if (index < 0) throw new Error(`Ungültiges Base32-Zeichen: ${char}`);
    bits += index.toString(2).padStart(5, '0');
  }
  const bytes = bits.match(/.{8}/g) ?? [];
  return Buffer.from(bytes.map((byte) => Number.parseInt(byte, 2)));
}

export const currentStep = (at = Date.now()): number => Math.floor(at / STEP_MS);

/** Code für den Zeitschritt `step` (Standard: jetzt). */
export function totpCode(secret: string, step = currentStep()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const value = (digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(value).padStart(6, '0');
}

/**
 * Wartet auf den nächsten Zeitschritt und liefert dessen Code. Nötig, weil ein bereits
 * verwendeter Code (bzw. Zeitschritt) kein zweites Mal gilt (Replay-Schutz).
 */
export async function nextTotpCode(secret: string): Promise<string> {
  const step = currentStep() + 1;
  const wait = step * STEP_MS - Date.now() + 500;
  await new Promise((resolve) => setTimeout(resolve, wait));
  return totpCode(secret, step);
}
