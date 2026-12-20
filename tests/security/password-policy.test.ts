/**
 * Passwort-Richtlinie auf allen Wegen, auf denen ein Passwort gesetzt wird (Plan B §1.3):
 * `scripts/create-admin.mjs` (setup.sh) und `passwordService.checkPolicy()` (Einladung, Reset,
 * Passwortwechsel) verwenden dieselbe gebündelte Top-100k-Sperrliste.
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { passwordService } from '@/server/auth/password-service';
import { getDb } from '@/server/db/client';
import { users } from '@/server/db/schema';
import {
  PASSWORD_BLOCKLIST_RELATIVE_PATH,
  isCommonPassword,
  loadPasswordBlocklist,
} from '../../scripts/lib/password-blocklist.mjs';

const run = promisify(execFile);
const repoRoot = path.resolve(import.meta.dirname, '../..');
const SCRIPT = path.join(repoRoot, 'scripts/create-admin.mjs');

async function createAdmin(email: string, password: string) {
  const dir = mkdtempSync(path.join(tmpdir(), 'ipam-sec-admin-'));
  const file = path.join(dir, 'pw');
  writeFileSync(file, `${password}\n`, { mode: 0o600 });
  try {
    const { stdout } = await run(
      process.execPath,
      [SCRIPT, '--email', email, '--name', 'Admin', '--password-file', file, '--json'],
      {
        env: {
          PATH: process.env.PATH,
          DATABASE_URL: process.env.DATABASE_URL,
          BASE_URL: 'https://ipam.example.test',
        } as unknown as NodeJS.ProcessEnv,
      },
    );
    return { code: 0, stdout, stderr: '' };
  } catch (error) {
    const failure = error as { code: number; stdout: string; stderr: string };
    return { code: failure.code, stdout: failure.stdout, stderr: failure.stderr };
  }
}

describe('gebündelte Sperrliste', () => {
  it('liegt im Repository, ist vollständig und wird ins Image übernommen', () => {
    const file = path.join(repoRoot, PASSWORD_BLOCKLIST_RELATIVE_PATH);
    expect(existsSync(file)).toBe(true);
    const entries = gunzipSync(readFileSync(file)).toString('utf8').split('\n').filter(Boolean);
    expect(entries.length).toBeGreaterThan(95_000);
    expect(loadPasswordBlocklist(file).size).toBe(entries.length);
    // `scripts/` wird vollständig ins Standalone-Artefakt und ins Image kopiert …
    expect(readFileSync(path.join(repoRoot, 'next.config.ts'), 'utf8')).toContain(
      "'./scripts/**/*'",
    );
    const dockerfile = readFileSync(path.join(repoRoot, 'deploy/docker/app.Dockerfile'), 'utf8');
    expect(dockerfile).toContain('COPY --from=build /src/scripts ./scripts');
    // … und der Image-Build prüft, dass sie ladbar ist.
    expect(dockerfile).toContain('password-blocklist.mjs');
    // Die Lizenz der Quelle ist vermerkt.
    const notices = readFileSync(path.join(repoRoot, 'THIRD_PARTY_NOTICES.md'), 'utf8');
    expect(notices).toContain('SecLists');
    expect(notices).toContain('MIT License');
    expect(notices).toContain('Copyright (c) 2018 Daniel Miessler');
  });

  it('App und Skript urteilen gleich', async () => {
    const list = loadPasswordBlocklist();
    for (const password of [
      'manchesterunited',
      'Liverpool2024!',
      'jennifer1234!',
      'auckland2010',
    ]) {
      expect(isCommonPassword(password, list), password).toBe(true);
      expect(await passwordService.checkPolicy(password, {}), password).toContain('blocklisted');
    }
    for (const password of ['Tintenfisch-Geige-Morgen-41', 'vier zufällige wörter reichen aus']) {
      expect(isCommonPassword(password, list), password).toBe(false);
      expect(await passwordService.checkPolicy(password, {})).toEqual([]);
    }
  });
});

describe('create-admin.mjs', () => {
  it.each(['manchesterunited', 'Liverpool2024!', 'MANCHESTERUNITED', 'jennifer1234!'])(
    'lehnt ein häufiges Passwort ab (%s): Exit 2, kein Konto',
    async (password) => {
      const email = `weak-${Buffer.from(password).toString('hex').slice(0, 12)}@example.test`;
      const result = await createAdmin(email, password);
      expect(result.code).toBe(2);
      expect(JSON.parse(result.stdout)).toMatchObject({ ok: false });
      expect(result.stderr).toContain('Sperrliste');
      // Das Passwort selbst steht in keiner Ausgabe.
      expect(result.stdout + result.stderr).not.toContain(password);
      expect(await getDb().select().from(users).where(eq(users.email, email))).toEqual([]);
    },
    30_000,
  );

  it('nimmt eine Passphrase an', async () => {
    const result = await createAdmin('ok@example.test', 'Tintenfisch-Geige-Morgen-41');
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, inviteLink: null });
  }, 30_000);
});
