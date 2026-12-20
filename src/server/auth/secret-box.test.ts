import { afterEach, describe, expect, it } from 'vitest';
import { resetEnvCache } from '../config/env';
import { parseKeyring, secretBox } from './secret-box';

const KEY_A = 'a'.repeat(40);
const KEY_B = 'b'.repeat(40);

function useKey(value: string) {
  process.env.APP_ENCRYPTION_KEY = value;
  resetEnvCache();
}

afterEach(() => {
  delete process.env.APP_ENCRYPTION_KEY;
  resetEnvCache();
});

describe('secretBox', () => {
  it('verschlüsselt mit AES-256-GCM und entschlüsselt nur mit passender AAD', () => {
    useKey(KEY_A);
    const { ciphertext, keyVersion } = secretBox.encrypt('JBSWY3DPEHPK3PXP', 'user_totp:1');
    expect(keyVersion).toBe(1);
    expect(ciphertext).not.toContain('JBSWY3DPEHPK3PXP');
    expect(secretBox.decrypt(ciphertext, 'user_totp:1', 1)).toBe('JBSWY3DPEHPK3PXP');
    expect(() => secretBox.decrypt(ciphertext, 'user_totp:2', 1)).toThrow();
    // Zufälliger IV: gleiche Eingabe ⇒ anderes Chiffrat
    expect(secretBox.encrypt('JBSWY3DPEHPK3PXP', 'user_totp:1').ciphertext).not.toBe(ciphertext);
  });

  it('erkennt Manipulation', () => {
    useKey(KEY_A);
    const { ciphertext } = secretBox.encrypt('geheim', 'x');
    const raw = Buffer.from(ciphertext, 'base64url');
    raw[raw.length - 1]! ^= 1;
    expect(() => secretBox.decrypt(raw.toString('base64url'), 'x', 1)).toThrow();
  });

  it('Keyring: verschlüsselt mit der höchsten Version, alte bleiben lesbar', () => {
    useKey(KEY_A);
    const old = secretBox.encrypt('alt', 'x');
    useKey(`1:${KEY_A},2:${KEY_B}`);
    const fresh = secretBox.encrypt('neu', 'x');
    expect(fresh.keyVersion).toBe(2);
    expect(secretBox.decrypt(old.ciphertext, 'x', old.keyVersion)).toBe('alt');
    expect(secretBox.decrypt(fresh.ciphertext, 'x', 2)).toBe('neu');
    expect(() => secretBox.decrypt(fresh.ciphertext, 'x', 3)).toThrow(/Schlüsselversion 3/);
  });

  it('lehnt fehlende, zu kurze oder gemischte Schlüssel ab', () => {
    expect(() => secretBox.encrypt('x', 'y')).toThrow(/APP_ENCRYPTION_KEY fehlt/);
    expect(() => parseKeyring('kurz')).toThrow(/zu kurz/);
    expect(() => parseKeyring(`${KEY_A},${KEY_B}`)).toThrow(/Format/);
    expect(() => parseKeyring(`1:${KEY_A},1:${KEY_B}`)).toThrow(/doppelt/);
  });
});
