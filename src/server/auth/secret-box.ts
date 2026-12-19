/**
 * `secretBox` – AES-256-GCM für gespeicherte Geheimnisse (TOTP-Secrets, Entra-Client-Secret,
 * OIDC-State-Cookie). Besitzer: AP-B3.
 *
 * Keyring aus `APP_ENCRYPTION_KEY` (Docker-Secret `ipam_app_encryption_key`):
 *   - ein einzelner Wert (≥ 32 Zeichen)          → Schlüsselversion 1
 *   - `1:<geheim>,2:<geheim>` (kommagetrennt)    → mehrere Versionen; verschlüsselt wird mit der
 *                                                  höchsten, entschlüsselt mit der gespeicherten.
 * Der eigentliche Schlüssel entsteht per HKDF-SHA256 aus dem Geheimnis (Info enthält die Version).
 *
 * Format des Chiffrats: base64url(IV[12] ‖ Tag[16] ‖ Ciphertext). Die AAD bindet das Chiffrat an
 * seinen Datensatz (z. B. `user_totp:42`) – ein kopiertes Chiffrat lässt sich an anderer Stelle
 * nicht entschlüsseln.
 */
import 'server-only';
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { getEnv } from '../config/env';
import type { SecretBox } from '../contracts/auth';

const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const HKDF_SALT = 'zorma-ipam/secret-box';

interface Keyring {
  current: number;
  keys: Map<number, Buffer>;
}

let cache: { source: string; keyring: Keyring } | undefined;

function deriveKey(secret: string, version: number): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, HKDF_SALT, `aes-256-gcm:v${version}`, 32));
}

/** Zerlegt `APP_ENCRYPTION_KEY` in einen Keyring (exportiert für Tests). */
export function parseKeyring(source: string): Keyring {
  const keys = new Map<number, Buffer>();
  const entries = source
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  const versioned = entries.every((entry) => /^\d+:.{32,}$/s.test(entry));
  if (entries.length > 1 && !versioned) {
    throw new Error('APP_ENCRYPTION_KEY: mehrere Schlüssel nur im Format `<version>:<geheim>`');
  }
  if (versioned && entries.length > 0) {
    for (const entry of entries) {
      const index = entry.indexOf(':');
      const version = Number(entry.slice(0, index));
      if (!Number.isSafeInteger(version) || version < 1) {
        throw new Error('APP_ENCRYPTION_KEY: ungültige Schlüsselversion');
      }
      if (keys.has(version)) throw new Error(`APP_ENCRYPTION_KEY: Version ${version} doppelt`);
      keys.set(version, deriveKey(entry.slice(index + 1), version));
    }
  } else {
    if (source.trim().length < 32) throw new Error('APP_ENCRYPTION_KEY ist zu kurz (min. 32)');
    keys.set(1, deriveKey(source.trim(), 1));
  }
  return { current: Math.max(...keys.keys()), keys };
}

function keyring(): Keyring {
  const source = getEnv().APP_ENCRYPTION_KEY;
  if (!source) {
    throw new Error('APP_ENCRYPTION_KEY fehlt – Geheimnisse können nicht verschlüsselt werden');
  }
  if (cache?.source !== source) cache = { source, keyring: parseKeyring(source) };
  return cache.keyring;
}

export const secretBox: SecretBox = {
  encrypt(plaintext, aad) {
    const ring = keyring();
    const key = ring.keys.get(ring.current)!;
    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_LENGTH });
    cipher.setAAD(Buffer.from(aad, 'utf8'));
    const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      ciphertext: Buffer.concat([iv, tag, body]).toString('base64url'),
      keyVersion: ring.current,
    };
  },

  decrypt(ciphertext, aad, keyVersion) {
    const key = keyring().keys.get(keyVersion);
    if (!key) throw new Error(`secretBox: Schlüsselversion ${keyVersion} nicht im Keyring`);
    const raw = Buffer.from(ciphertext, 'base64url');
    if (raw.length < IV_LENGTH + TAG_LENGTH) throw new Error('secretBox: Chiffrat zu kurz');
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, IV_LENGTH), {
      authTagLength: TAG_LENGTH,
    });
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(raw.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH));
    return Buffer.concat([
      decipher.update(raw.subarray(IV_LENGTH + TAG_LENGTH)),
      decipher.final(),
    ]).toString('utf8');
  },
};
