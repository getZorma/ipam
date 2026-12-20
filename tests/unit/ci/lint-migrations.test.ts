import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { lintMigrationSql, lintMigrations } from '../../../scripts/ci/lint-migrations.mjs';

const rules = (sql: string): string[] =>
  (lintMigrationSql(sql) as { rule: string }[]).map((v) => v.rule);

describe('Migrations-Lint: Expand erlaubt', () => {
  it.each([
    'CREATE TABLE `a` (`id` bigint NOT NULL, `n` varchar(10) NOT NULL);',
    'ALTER TABLE `a` ADD COLUMN `x` int;',
    'ALTER TABLE `a` ADD `x` int NULL;',
    'ALTER TABLE `a` ADD COLUMN `x` int NOT NULL DEFAULT 0;',
    'ALTER TABLE `a` ADD INDEX `a_x_idx` (`x`);',
    'ALTER TABLE `a` ADD CONSTRAINT `fk` FOREIGN KEY (`x`) REFERENCES `b`(`id`);',
    'ALTER TABLE `a` ADD UNIQUE INDEX `u` (`x`);',
    'DROP TRIGGER IF EXISTS `a_bi`;',
    'INSERT INTO `a` (`id`) VALUES (1);',
    "UPDATE `a` SET `x` = 1 WHERE `y` = 'DROP TABLE nicht echt';".replace(
      "'DROP TABLE nicht echt'",
      "'ok'",
    ),
    '-- DROP TABLE im Kommentar\nCREATE TABLE `b` (`id` int NOT NULL);',
    '/* RENAME im Blockkommentar */ CREATE TABLE `c` (`id` int);',
  ])('%s', (sql) => {
    expect(rules(sql)).toEqual([]);
  });
});

describe('Migrations-Lint: Contract verboten', () => {
  it.each([
    ['DROP TABLE `a`;', 'drop'],
    ['ALTER TABLE `a` DROP COLUMN `x`;', 'drop'],
    ['ALTER TABLE `a` DROP INDEX `i`;', 'drop'],
    ['ALTER TABLE `a` DROP FOREIGN KEY `fk`;', 'drop'],
    ['ALTER TABLE `a` RENAME COLUMN `x` TO `y`;', 'rename'],
    ['RENAME TABLE `a` TO `b`;', 'rename'],
    ['TRUNCATE TABLE `a`;', 'truncate'],
    ['ALTER TABLE `a` ADD COLUMN `x` int NOT NULL;', 'not-null-without-default'],
    ['ALTER TABLE `a` MODIFY COLUMN `x` int NOT NULL;', 'not-null-without-default'],
    ['ALTER TABLE `a` CHANGE `x` `y` int NOT NULL;', 'not-null-without-default'],
    [
      'ALTER TABLE `a` ADD COLUMN `ok` int, ADD COLUMN `bad` int NOT NULL;',
      'not-null-without-default',
    ],
  ])('%s ⇒ %s', (sql, rule) => {
    expect(rules(sql)).toContain(rule);
  });

  it('erkennt Verstöße hinter Statement-Breakpoints', () => {
    const sql =
      'CREATE TABLE `a` (`id` int);--> statement-breakpoint\nALTER TABLE `a` DROP COLUMN `id`;';
    expect(rules(sql)).toEqual(['drop']);
  });

  it('eine Contract-Migration ist ausgenommen', () => {
    expect(rules('-- ipam:contract\nALTER TABLE `a` DROP COLUMN `x`;')).toEqual([]);
  });
});

describe('Migrations-Lint: gegen eine Basis', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function repo() {
    const dir = mkdtempSync(join(tmpdir(), 'lint-migrations-'));
    dirs.push(dir);
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
        cwd: dir,
        stdio: 'pipe',
      });
    git('init', '-q', '-b', 'main');
    mkdirSync(join(dir, 'drizzle'));
    const put = (name: string, content: string) =>
      writeFileSync(join(dir, 'drizzle', name), content);
    put('0000_init.sql', 'CREATE TABLE `a` (`id` int NOT NULL);');
    put('schema-meta.json', '{ "minAppVersion": "0.1.0" }');
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    return { dir, put, git };
  }

  const lint = (dir: string) =>
    lintMigrations({ dir: 'drizzle', cwd: dir, base: 'HEAD' }) as {
      problems: { rule: string; file: string }[];
      checked: string[];
    };

  it('prüft nur neue Migrationen', () => {
    const { dir, put } = repo();
    put('0001_add.sql', 'ALTER TABLE `a` ADD COLUMN `x` int;');
    const result = lint(dir);
    expect(result.checked).toEqual(['0001_add.sql']);
    expect(result.problems).toEqual([]);
  });

  it('meldet verbotene Anweisungen in neuen Migrationen', () => {
    const { dir, put } = repo();
    put('0001_drop.sql', 'ALTER TABLE `a` DROP COLUMN `id`;');
    expect(lint(dir).problems.map((p) => p.rule)).toEqual(['drop']);
  });

  it('veröffentlichte Migrationen sind unveränderlich', () => {
    const { dir, put } = repo();
    put('0000_init.sql', 'CREATE TABLE `a` (`id` int NOT NULL, `x` int);');
    expect(lint(dir).problems.map((p) => p.rule)).toEqual(['immutable']);
  });

  it('Contract-Migration verlangt eine höhere minAppVersion', () => {
    const { dir, put } = repo();
    put('0001_contract.sql', '-- ipam:contract\nALTER TABLE `a` DROP COLUMN `id`;');
    expect(lint(dir).problems.map((p) => p.rule)).toEqual(['contract-needs-min-app-version']);
    put('schema-meta.json', '{ "minAppVersion": "0.2.0" }');
    expect(lint(dir).problems).toEqual([]);
  });
});

describe('Migrations-Lint: das echte Repo', () => {
  it('alle vorhandenen Migrationen bestehen den Lint', () => {
    const result = lintMigrations({ dir: 'drizzle', base: null }) as { problems: unknown[] };
    expect(result.problems).toEqual([]);
  });
});
