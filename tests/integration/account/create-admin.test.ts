/**
 * AP-B3 – `scripts/create-admin.mjs` (Vertrag docs/contracts/ipamctl.md §8): erster lokaler
 * Superadmin per Einmal-Link oder Passwortdatei, idempotent (`reset-admin`).
 */
import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { verify } from '@node-rs/argon2';
import { and, eq, isNull } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { auditLog, roleAssignments, userTokens, users } from '@/server/db/schema';
import { createCustomer, createUser } from '@tests/factories';

const run = promisify(execFile);
const SCRIPT = path.resolve('scripts/create-admin.mjs');

async function createAdmin(args: string[], env: Record<string, string> = {}) {
  try {
    const { stdout } = await run(process.execPath, [SCRIPT, ...args], {
      env: {
        PATH: process.env.PATH,
        DATABASE_URL: process.env.DATABASE_URL,
        BASE_URL: 'https://ipam.example.test',
        ...env,
      } as unknown as NodeJS.ProcessEnv,
    });
    return { code: 0, stdout };
  } catch (error) {
    const failure = error as { code: number; stdout: string; stderr: string };
    return { code: failure.code, stdout: failure.stdout, stderr: failure.stderr };
  }
}

describe('create-admin.mjs', () => {
  it('legt den ersten Superadmin als lokales, eingeladenes Konto an (Einmal-Link)', async () => {
    const result = await createAdmin(['--email', 'Root@Example.test', '--name', 'Root', '--json']);
    expect(result.code).toBe(0);
    const out = JSON.parse(result.stdout) as { ok: boolean; userId: number; inviteLink: string };
    expect(out.ok).toBe(true);
    expect(out.inviteLink).toMatch(/^https:\/\/ipam\.example\.test\/invite\/[A-Za-z0-9_-]{43}$/);

    const [user] = await getDb().select().from(users).where(eq(users.id, out.userId));
    expect(user).toMatchObject({
      type: 'staff',
      email: 'root@example.test',
      status: 'invited',
      passwordHash: null,
    });
    const roles = await getDb()
      .select()
      .from(roleAssignments)
      .where(eq(roleAssignments.userId, out.userId));
    expect(roles).toEqual([
      expect.objectContaining({ role: 'superadmin', scopeType: 'global', source: 'manual' }),
    ]);
    const actions = (
      await getDb().select().from(auditLog).where(eq(auditLog.entityId, out.userId))
    ).map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['user.create', 'user.invited']));
  });

  it('idempotent: zweiter Aufruf erzeugt nur einen neuen Link, der alte verfällt', async () => {
    const first = JSON.parse(
      (await createAdmin(['--email', 'reset@example.test', '--name', 'Reset', '--json'])).stdout,
    ) as { userId: number };
    const second = JSON.parse(
      (await createAdmin(['--email', 'reset@example.test', '--name', 'Reset', '--json'])).stdout,
    ) as { userId: number; inviteLink: string };
    expect(second.userId).toBe(first.userId);
    const open = await getDb()
      .select()
      .from(userTokens)
      .where(and(eq(userTokens.userId, first.userId), isNull(userTokens.usedAt)));
    expect(open).toHaveLength(1);
    const roles = await getDb()
      .select()
      .from(roleAssignments)
      .where(eq(roleAssignments.userId, first.userId));
    expect(roles).toHaveLength(1);
  });

  it('Notfallzugang: deaktiviertes Betreiberkonto wird wieder erreichbar', async () => {
    const existing = await createUser({ email: 'old@example.test', status: 'disabled' });
    const result = await createAdmin(['--email', 'old@example.test', '--name', 'Alt', '--json']);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, userId: existing.id });
    const [user] = await getDb().select().from(users).where(eq(users.id, existing.id));
    expect(user!.status).toBe('invited');
  });

  it('mit Passwortdatei: Argon2id-Hash, aktiv, kein Link', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ipam-admin-'));
    const file = path.join(dir, 'pw');
    writeFileSync(file, 'ein-sehr-gutes-passwort\n', { mode: 0o600 });
    const result = await createAdmin([
      '--email',
      'pw@example.test',
      '--name',
      'Passwort',
      '--password-file',
      file,
      '--json',
    ]);
    const out = JSON.parse(result.stdout) as { userId: number; inviteLink: string | null };
    expect(out.inviteLink).toBeNull();
    const [user] = await getDb().select().from(users).where(eq(users.id, out.userId));
    expect(user!.status).toBe('active');
    expect(user!.passwordHash).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$/);
    expect(await verify(user!.passwordHash!, 'ein-sehr-gutes-passwort')).toBe(true);
  }, 20_000);

  it('Konfigurationsfehler ⇒ Exit 2; Kundenkonto ⇒ Exit 2', async () => {
    expect((await createAdmin(['--name', 'x'])).code).toBe(2);
    const dir = mkdtempSync(path.join(tmpdir(), 'ipam-admin-'));
    writeFileSync(path.join(dir, 'pw'), 'kurz');
    expect(
      (
        await createAdmin([
          '--email',
          'short@example.test',
          '--name',
          'x',
          '--password-file',
          path.join(dir, 'pw'),
        ])
      ).code,
    ).toBe(2);
    const customer = await createCustomer();
    await createUser({ customerId: customer.id, email: 'kunde@example.test' });
    const result = await createAdmin(['--email', 'kunde@example.test', '--name', 'K', '--json']);
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: false });
  });
});
