/**
 * Passwörter lokaler Konten (Plan B §1.3) – Besitzer AP-B1.
 *
 * - Hashing: Argon2id mit m = 64 MiB, t = 3, p = 1; die Parameter stehen im Hash. Weicht ein
 *   gespeicherter Hash davon ab, meldet `needsRehash()` das – der Login rechnet dann neu.
 * - `verify(null, …)` rechnet gegen einen Dummy-Hash, damit unbekannte Konten nicht an der
 *   Antwortzeit erkennbar sind.
 * - Richtlinie: Länge (Standard 12–128), keine Kompositionsregeln, Sperrliste häufiger
 *   Passwörter (gebündelte Top-100k-Liste aus `password-blocklist.ts` plus eigene Wortstämme)
 *   und Muster, Vergleich mit E-Mail/Name, optional HIBP (k-Anonymität).
 */
import 'server-only';
import { createHash, randomBytes } from 'node:crypto';
import { type Algorithm, hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2';
import { getEnv } from '../config/env';
import {
  PASSWORD_MAX_LENGTH,
  type PasswordPolicyIssue,
  type PasswordService,
} from '../contracts/auth';
import { logger } from '../log';
import {
  MAX_DECORATION_LENGTH,
  MIN_STEM_LENGTH,
  isCommonPassword,
  isCommonPasswordExact,
} from './password-blocklist';

/** `Algorithm.Argon2id` – als Zahl, weil `const enum` mit `isolatedModules` nicht importierbar ist. */
const ARGON2ID = 2 as Algorithm;

export const ARGON2_PARAMS = {
  /** KiB – 64 MiB. */
  memoryCost: 65_536,
  timeCost: 3,
  parallelism: 1,
} as const;

const ARGON2_OPTIONS = { algorithm: ARGON2ID, ...ARGON2_PARAMS, outputLen: 32 } as const;

/** Eingaben über dieser Länge werden nie gehasht (Schutz vor Rechenzeit-Angriffen). */
const VERIFY_MAX_LENGTH = 1024;

const HASH_PATTERN =
  /^\$argon2id\$v=(\d+)\$m=(\d+),t=(\d+),p=(\d+)\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/;

let dummyHash: Promise<string> | undefined;

/** Hash eines nie vergebenen Zufallswerts mit den aktuellen Parametern (einmal je Prozess). */
function getDummyHash(): Promise<string> {
  dummyHash ??= argon2Hash(randomBytes(32).toString('hex'), ARGON2_OPTIONS);
  return dummyHash;
}

// --- Richtlinie -------------------------------------------------------------------------

/**
 * Eigene Wortstämme (kleingeschrieben) – ergänzen die gebündelte Top-100k-Liste um deutsche
 * Begriffe und solche aus dem Umfeld der Anwendung. Geprüft wird das Passwort selbst sowie
 * sein Stamm ohne angehängte Ziffern/Sonderzeichen und ohne Leetspeak – so fällt auch
 * `P@ssw0rd2024!` darunter. Reine Muster (Wiederholungen, Folgen, Tastaturläufe) erkennt
 * {@link isPattern} ohne Liste.
 */
const BLOCKLIST: ReadonlySet<string> = new Set(
  `password passwort passw0rd kennwort geheim geheimnis secret letmein welcome willkommen
  hallo hello hallohallo admin administrator root toor superuser sysadmin login default
  changeme changeit change wechseln test testtest tester testing temp temporary demo guest
  gast user benutzer master manager supervisor operator service support helpdesk
  qwerty qwertz qwertyuiop qwertzuiop asdfgh asdfghjkl yxcvbnm zxcvbnm 1q2w3e4r 1q2w3e4r5t
  qazwsx qayxsw iloveyou ichliebedich schatz liebe love sunshine sonnenschein princess
  prinzessin dragon drache monkey football fussball baseball basketball hockey soccer
  superman batman starwars pokemon matrix trustno1 whatever freedom freiheit shadow schatten
  michael daniel thomas andreas stefan martin christian alexander sebastian jessica jennifer
  michelle charlie ashley computer internet netzwerk network server router switch firewall
  cisco juniper mikrotik ubiquiti netgear windows linux ubuntu debian oracle mysql mariadb
  postgres database datenbank ipam zorma zormaipam subnet gateway sommer winter herbst
  fruehling frühling summer spring autumn montag dienstag mittwoch donnerstag freitag samstag
  sonntag januar februar maerz märz april juni juli august september oktober november
  dezember berlin hamburg muenchen münchen koeln köln frankfurt stuttgart deutschland germany
  schalke dortmund bayern werder mercedes porsche ferrari mustang harley corvette
  access zugang zugriff sicherheit security passwordpassword adminadmin abcdef abcdefgh
  correcthorsebatterystaple`
    .split(/\s+/)
    .filter(Boolean),
);

const LEET: Readonly<Record<string, string>> = {
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '8': 'b',
  '@': 'a',
  $: 's',
  '!': 'i',
  '+': 't',
};

const KEYBOARD_ROWS = [
  '1234567890',
  'qwertzuiopü',
  'qwertyuiop',
  'asdfghjklöä',
  'asdfghjkl',
  'yxcvbnm',
  'zxcvbnm',
  'abcdefghijklmnopqrstuvwxyz',
];

/** Besteht `value` nur aus einem Lauf entlang einer Zeile (vor- oder rückwärts, mit Umbruch)? */
function isRun(value: string): boolean {
  if (value.length < 4) return false;
  return KEYBOARD_ROWS.some((row) => {
    for (const line of [row, [...row].reverse().join('')]) {
      const start = line.indexOf(value[0]!);
      if (start < 0) continue;
      let ok = true;
      for (let i = 1; i < value.length && ok; i++) {
        ok = value[i] === line[(start + i) % line.length];
      }
      if (ok) return true;
    }
    return false;
  });
}

/** Kleinste Einheit, aus deren Wiederholung `value` besteht (oder `value` selbst). */
function repeatedUnit(value: string): string {
  for (let size = 1; size <= value.length / 2; size++) {
    if (value.length % size !== 0) continue;
    const unit = value.slice(0, size);
    if (unit.repeat(value.length / size) === value) return unit;
  }
  return value;
}

/** Wiederholungen (`aaaaaaaaaaaa`, `abcabcabcabc`), Folgen und Tastaturläufe. */
function isPattern(value: string): boolean {
  if (isRun(value)) return true;
  const unit = repeatedUnit(value);
  if (unit !== value && (unit.length <= 4 || isRun(unit) || BLOCKLIST.has(unit))) return true;
  // Zwei bis drei aneinandergehängte Läufe, z. B. `qwertz123456`.
  for (let cut = 4; cut <= value.length - 4; cut++) {
    if (isRun(value.slice(0, cut)) && isRun(value.slice(cut))) return true;
  }
  return false;
}

const unleet = (value: string): string => [...value].map((char) => LEET[char] ?? char).join('');

/** Stamm ohne angehängte/vorangestellte Ziffern und Sonderzeichen. */
const stem = (value: string): string => value.replace(/^[^a-zäöüß]+|[^a-zäöüß]+$/g, '');

/**
 * Treffer in der Top-100k-Liste: das Passwort selbst, ein Listeneintrag mit kurzem Anhängsel
 * (`jennifer1234!`) oder dasselbe in Leetspeak (`J3nn!fer1234`). Für lange Anhängsel gilt die
 * Liste bewusst nicht – ein Zufallspasswort darf mit einem häufigen Wort beginnen.
 */
function isCommon(lower: string): boolean {
  if (isCommonPassword(lower) || isCommonPasswordExact(unleet(lower))) return true;
  const core = stem(lower);
  if (lower.length - core.length > MAX_DECORATION_LENGTH) return false;
  const plain = stem(unleet(core));
  return plain !== core && plain.length >= MIN_STEM_LENGTH && isCommonPasswordExact(plain);
}

export function isBlocklisted(password: string): boolean {
  const lower = password.toLowerCase();
  if (isCommon(lower)) return true;
  const candidates = new Set([lower, stem(lower), unleet(lower), stem(unleet(stem(lower)))]);
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (BLOCKLIST.has(candidate) || isPattern(candidate)) return true;
    const unit = repeatedUnit(candidate);
    if (unit !== candidate && BLOCKLIST.has(unit)) return true;
  }
  // Nur Ziffern/Sonderzeichen (z. B. Geburtsdaten, Telefonnummern) bis 16 Zeichen.
  return !/[a-zäöüß]/.test(lower) && lower.length <= 16;
}

/** Enthält das Passwort Teile der E-Mail-Adresse oder des Namens (ab 4 Zeichen)? */
export function containsIdentity(
  password: string,
  context: { email?: string; displayName?: string },
): boolean {
  const lower = password.toLowerCase();
  const compact = lower.replace(/[^a-z0-9äöüß]/g, '');
  const tokens = new Set<string>();
  if (context.email) {
    const [local = '', domain = ''] = context.email.toLowerCase().split('@');
    tokens.add(local);
    for (const part of local.split(/[^a-z0-9äöüß]+/)) tokens.add(part);
    // Domain ohne TLD (`firma` aus `firma.example`).
    for (const label of domain.split('.').slice(0, -1)) tokens.add(label);
  }
  if (context.displayName) {
    for (const part of context.displayName.toLowerCase().split(/[^a-z0-9äöüß]+/)) tokens.add(part);
  }
  for (const token of tokens) {
    if (token.length < 4) continue;
    if (lower.includes(token) || compact.includes(token.replace(/[^a-z0-9äöüß]/g, ''))) return true;
  }
  return false;
}

const HIBP_TIMEOUT_MS = 3_000;

/**
 * HIBP „Pwned Passwords“ mit k-Anonymität: Es verlassen nur die ersten 5 Zeichen des SHA-1 das
 * System. Nicht erreichbar ⇒ keine Aussage (die übrigen Prüfungen gelten weiter).
 */
async function isBreached(password: string): Promise<boolean> {
  const digest = createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase();
  const prefix = digest.slice(0, 5);
  const suffix = digest.slice(5);
  try {
    const response = await fetch(`https://api.pwnedpasswords.com/range/${prefix}`, {
      headers: { 'add-padding': 'true', 'user-agent': 'zorma-ipam' },
      signal: AbortSignal.timeout(HIBP_TIMEOUT_MS),
      cache: 'no-store',
    });
    if (!response.ok) return false;
    const body = await response.text();
    for (const line of body.split('\n')) {
      const [candidate, count] = line.trim().split(':');
      if (candidate === suffix) return Number(count) > 0;
    }
    return false;
  } catch (error) {
    logger.warn({ err: error }, 'HIBP-Prüfung nicht möglich');
    return false;
  }
}

export const passwordService: PasswordService = {
  async hash(password) {
    if (password.length === 0 || password.length > VERIFY_MAX_LENGTH) {
      throw new Error('Passwortlänge außerhalb des zulässigen Bereichs');
    }
    return argon2Hash(password, ARGON2_OPTIONS);
  },

  async verify(hash, password) {
    // Überlange Eingaben wie ein falsches Passwort behandeln, aber dieselbe Rechenzeit aufwenden.
    const candidate = password.length > VERIFY_MAX_LENGTH ? '' : password;
    if (hash === null || !HASH_PATTERN.test(hash)) {
      await argon2Verify(await getDummyHash(), candidate).catch(() => false);
      return false;
    }
    try {
      const ok = await argon2Verify(hash, candidate);
      return ok && candidate === password;
    } catch {
      return false;
    }
  },

  needsRehash(hash) {
    const match = HASH_PATTERN.exec(hash);
    if (!match) return true;
    const [, version, memory, time, parallelism] = match;
    return (
      Number(version) !== 19 ||
      Number(memory) !== ARGON2_PARAMS.memoryCost ||
      Number(time) !== ARGON2_PARAMS.timeCost ||
      Number(parallelism) !== ARGON2_PARAMS.parallelism
    );
  },

  async checkPolicy(password, context) {
    const env = getEnv();
    const issues: PasswordPolicyIssue[] = [];
    // Länge in Zeichen (Codepoints), nicht in UTF-16-Einheiten.
    const length = [...password].length;
    if (length < env.AUTH_PASSWORD_MIN_LENGTH) issues.push('too_short');
    if (length > PASSWORD_MAX_LENGTH) issues.push('too_long');
    if (isBlocklisted(password)) issues.push('blocklisted');
    if (containsIdentity(password, context)) issues.push('contains_identity');
    if (issues.length === 0 && env.AUTH_HIBP_CHECK && (await isBreached(password))) {
      issues.push('breached');
    }
    return issues;
  },
};
