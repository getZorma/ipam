/** Passwörter (AP-B1): Argon2id-Parameter, Dummy-Verify, Rehash, Richtlinie. */
import { hash as argon2Hash } from '@node-rs/argon2';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetEnvCache } from '../config/env';
import {
  commonPasswords,
  isCommonPassword,
  resetPasswordBlocklistCache,
} from './password-blocklist';
import {
  ARGON2_PARAMS,
  containsIdentity,
  isBlocklisted,
  passwordService,
} from './password-service';

const GOOD = 'Marmelade-Fahrrad-Wolke-73';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetEnvCache();
});

// Argon2id mit 64 MiB braucht je Aufruf einige hundert Millisekunden – unter Last deutlich mehr.
describe('hash/verify', { timeout: 60_000 }, () => {
  it('hasht mit Argon2id, m = 64 MiB, t = 3, p = 1 – Parameter stehen im Hash', async () => {
    const hash = await passwordService.hash(GOOD);
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$/);
    expect(ARGON2_PARAMS).toEqual({ memoryCost: 65_536, timeCost: 3, parallelism: 1 });
    expect(await passwordService.verify(hash, GOOD)).toBe(true);
    expect(await passwordService.verify(hash, `${GOOD}x`)).toBe(false);
    // Jeder Hash hat ein eigenes Salt.
    expect(await passwordService.hash(GOOD)).not.toBe(hash);
    expect(passwordService.needsRehash(hash)).toBe(false);
  });

  it('Dummy-Verify bei unbekanntem Konto: rechnet, liefert aber immer false', async () => {
    const started = performance.now();
    expect(await passwordService.verify(null, GOOD)).toBe(false);
    const dummyMs = performance.now() - started;

    const hash = await passwordService.hash(GOOD);
    const startedReal = performance.now();
    await passwordService.verify(hash, 'falsch');
    const realMs = performance.now() - startedReal;

    // Gleiche Größenordnung (kein sofortiges Zurückkehren): mindestens ein Viertel der echten Zeit.
    expect(dummyMs).toBeGreaterThan(realMs / 4);
    expect(dummyMs).toBeGreaterThan(20);
  });

  it('kaputte oder fremde Hashes: false statt Ausnahme', async () => {
    for (const bad of [
      '',
      'klartext',
      '$2b$12$abcdefghijklmnopqrstuv',
      '$argon2id$v=19$m=1,t=1,p=1$x',
    ]) {
      expect(await passwordService.verify(bad, GOOD), bad).toBe(false);
    }
  });

  it('überlange Eingaben werden nie akzeptiert und nicht gehasht', async () => {
    const hash = await passwordService.hash(GOOD);
    expect(await passwordService.verify(hash, 'x'.repeat(5000))).toBe(false);
    await expect(passwordService.hash('x'.repeat(5000))).rejects.toThrow();
    await expect(passwordService.hash('')).rejects.toThrow();
  });

  it('needsRehash bei veralteten Parametern oder anderem Verfahren', async () => {
    const weak = await argon2Hash(GOOD, {
      algorithm: 2,
      memoryCost: 19_456,
      timeCost: 2,
      parallelism: 1,
    });
    expect(passwordService.needsRehash(weak)).toBe(true);
    // Der alte Hash bleibt prüfbar – erst der Login rechnet neu.
    expect(await passwordService.verify(weak, GOOD)).toBe(true);
    const argon2i = await argon2Hash(GOOD, {
      algorithm: 1,
      memoryCost: 65_536,
      timeCost: 3,
      parallelism: 1,
    });
    expect(passwordService.needsRehash(argon2i)).toBe(true);
    expect(passwordService.needsRehash('$2b$12$abcdefghijklmnopqrstuv')).toBe(true);
  });
});

describe('Richtlinie', () => {
  it('Länge 12–128 (Zeichen, nicht Bytes)', async () => {
    expect(await passwordService.checkPolicy('Kurz-7-Wolke', {})).toEqual([]);
    expect(await passwordService.checkPolicy('Kurz-7-Wolk', {})).toContain('too_short');
    expect(await passwordService.checkPolicy(`${'Wolke-Baum-7-'.repeat(10)}`, {})).toContain(
      'too_long',
    );
    // 12 Emojis sind 12 Zeichen.
    expect(await passwordService.checkPolicy('🙂🦊🌳🚲🍎🎹🧭🪁🛶🧩🪴🦉', {})).not.toContain(
      'too_short',
    );
  });

  it('keine Kompositionsregeln: eine lange Passphrase genügt', async () => {
    expect(await passwordService.checkPolicy('vier zufällige wörter reichen aus', {})).toEqual([]);
  });

  it('Mindestlänge ist konfigurierbar', async () => {
    vi.stubEnv('AUTH_PASSWORD_MIN_LENGTH', '16');
    resetEnvCache();
    expect(await passwordService.checkPolicy('Kurz-7-Wolke', {})).toContain('too_short');
  });

  it.each([
    'passwordpassword',
    'Password123456!',
    'P@ssw0rd2024!!',
    'qwertzuiopü1',
    'qwertyuiop123456',
    '123456789012',
    'aaaaaaaaaaaaaa',
    'abcabcabcabcabc',
    'abcdefghijklmnop',
    'Willkommen2024!',
    'Sommer2024!!!',
    'adminadminadmin',
    '2024-12-19-1985',
  ])('Sperrliste/Muster: %s', (password) => {
    expect(isBlocklisted(password)).toBe(true);
  });

  it.each([
    GOOD,
    'vier zufällige wörter reichen aus',
    'Xk9#mQ2$vL7@pR4!',
    'tischlampe-ruder-quarz',
  ])('nicht gesperrt: %s', (password) => {
    expect(isBlocklisted(password)).toBe(false);
  });

  it('Vergleich mit E-Mail und Name', async () => {
    const context = {
      email: 'erika.mustermann@firma-nord.example',
      displayName: 'Erika Mustermann',
    };
    expect(containsIdentity('Mustermann-2024-Wolke', context)).toBe(true);
    expect(containsIdentity('wolke-ERIKA-baum-77', context)).toBe(true);
    expect(containsIdentity('firma-nord-ist-toll-9', context)).toBe(true);
    expect(containsIdentity(GOOD, context)).toBe(false);
    // Kurze Namensteile (unter 4 Zeichen) zählen nicht.
    expect(containsIdentity('Tee-Fahrrad-Wolke-73', { displayName: 'Li Tee' })).toBe(false);
    expect(await passwordService.checkPolicy('Mustermann-2024-Wolke', context)).toEqual([
      'contains_identity',
    ]);
  });

  it('HIBP nur, wenn eingeschaltet – mit k-Anonymität (nur 5 Zeichen des SHA-1)', async () => {
    const fetchMock = vi.fn(async (url: string | URL) => {
      // SHA-1('Marmelade-Fahrrad-Wolke-73') wird nie vollständig übertragen.
      expect(String(url)).toMatch(/^https:\/\/api\.pwnedpasswords\.com\/range\/[0-9A-F]{5}$/);
      const { createHash } = await import('node:crypto');
      const digest = createHash('sha1').update(GOOD).digest('hex').toUpperCase();
      return new Response(`0000000000000000000000000000000000A:3\r\n${digest.slice(5)}:17\r\n`);
    });
    vi.stubGlobal('fetch', fetchMock);

    expect(await passwordService.checkPolicy(GOOD, {})).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();

    vi.stubEnv('AUTH_HIBP_CHECK', 'true');
    resetEnvCache();
    expect(await passwordService.checkPolicy(GOOD, {})).toEqual(['breached']);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Nicht erreichbar ⇒ keine Aussage, die übrigen Regeln gelten weiter.
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    expect(await passwordService.checkPolicy(GOOD, {})).toEqual([]);
  });
});

describe('Top-100k-Sperrliste (gebündelt)', () => {
  afterEach(() => {
    resetPasswordBlocklistCache();
  });

  it('ist vorhanden, vollständig und schnell', () => {
    const started = performance.now();
    const list = commonPasswords();
    const loadMs = performance.now() - started;
    expect(list).not.toBeNull();
    expect(list!.size).toBeGreaterThan(95_000);
    for (const entry of ['123456', 'password', 'qwerty', 'iloveyou', 'trustno1']) {
      expect(list!.has(entry), entry).toBe(true);
    }
    // Kleinschreibung und keine leeren Einträge.
    expect(list!.has('')).toBe(false);
    expect([...list!].every((entry) => entry === entry.toLowerCase())).toBe(true);
    expect(loadMs).toBeLessThan(2_000);

    const lookups = performance.now();
    for (let i = 0; i < 10_000; i++) isCommonPassword(`Marmelade-Fahrrad-${i}-Wolke`);
    expect(performance.now() - lookups).toBeLessThan(1_000);
  });

  // Einträge der Liste ab 12 Zeichen, die keine Regel der eingebauten Liste trifft.
  it.each(['avadakedavra', 'manchesterunited', 'MANCHESTERUNITED', 'auckland2010'])(
    'exakter Listeneintrag: %s',
    (password) => {
      expect(isCommonPassword(password)).toBe(true);
      expect(isBlocklisted(password)).toBe(true);
    },
  );

  it.each([
    'jennifer1234!',
    'Liverpool2024!!',
    '2024!Chelsea!!!',
    'J3nn!fer2024#',
    'Bu77erfly-2024',
    'elephant12345678',
  ])('häufiges Passwort mit Anhängsel oder Leetspeak: %s', (password) => {
    expect(isBlocklisted(password)).toBe(true);
  });

  it.each([
    // Langes Zufalls-Anhängsel hinter einem kurzen Listeneintrag.
    'thunder7$9#2@5&1!8',
    'x7$9#2@5&1!8',
    'elephant-9173648205',
    // Mehrere häufige Wörter als Passphrase.
    'elephant-butterfly-thunder',
    GOOD,
  ])('nicht gesperrt: %s', (password) => {
    expect(isBlocklisted(password)).toBe(false);
  });

  it('checkPolicy meldet blocklisted', async () => {
    expect(await passwordService.checkPolicy('manchesterunited', {})).toEqual(['blocklisted']);
    expect(await passwordService.checkPolicy('Liverpool2024!!', {})).toEqual(['blocklisted']);
  });

  it('fehlende Datei: eingebaute Liste und Muster gelten weiter', () => {
    vi.stubEnv('IPAM_PASSWORD_BLOCKLIST_FILE', '/nonexistent/password-blocklist.txt.gz');
    resetPasswordBlocklistCache();
    expect(commonPasswords()).toBeNull();
    expect(isBlocklisted('manchesterunited')).toBe(false);
    expect(isBlocklisted('Willkommen2024!')).toBe(true);
    expect(isBlocklisted('123456789012')).toBe(true);
    expect(isBlocklisted(GOOD)).toBe(false);
  });
});
