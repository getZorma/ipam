#!/usr/bin/env node
/**
 * Migrations-Lint (Plan B §3.5, docs/contracts/migrate.md): Expand/Contract.
 *
 * Ein normales Release erweitert das Schema nur. Verboten sind darin:
 *   - DROP TABLE / COLUMN / INDEX / KEY / FOREIGN KEY / CONSTRAINT / VIEW / PROCEDURE / FUNCTION,
 *   - RENAME (Tabelle, Spalte, Index),
 *   - ALTER … MODIFY/CHANGE, die eine Spalte auf NOT NULL ohne DEFAULT setzt,
 *   - ADD COLUMN … NOT NULL ohne DEFAULT (alte App-Version kann die Spalte nicht schreiben),
 *   - TRUNCATE.
 * Erlaubt bleiben CREATE …, ADD COLUMN (nullable oder mit DEFAULT), ADD INDEX/CONSTRAINT,
 * DROP TRIGGER (Trigger werden neu angelegt) und Daten-Migrationen (INSERT/UPDATE).
 *
 * Ein Contract-Release markiert seine Migration mit `-- ipam:contract` in den ersten Zeilen; dann
 * muss `drizzle/schema-meta.json` → `minAppVersion` gegenüber der Basis erhöht sein.
 *
 * Geprüft werden nur Migrationen, die gegenüber `--base <git-ref>` neu sind (bereits veröffentlichte
 * Migrationen sind unveränderlich: eine geänderte Datei ist ebenfalls ein Fehler). Ohne `--base`
 * werden alle Migrationen geprüft (`--all`).
 *
 *   node scripts/ci/lint-migrations.mjs [--dir drizzle] [--base origin/main] [--json]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CONTRACT_MARKER = /^\s*--\s*ipam:contract\b/m;

const FORBIDDEN = [
  {
    rule: 'drop',
    pattern:
      /\bDROP\s+(TABLE|COLUMN|INDEX|KEY|FOREIGN\s+KEY|CONSTRAINT|CHECK|VIEW|PROCEDURE|FUNCTION|SCHEMA|DATABASE)\b/i,
    message: 'DROP gehört in ein Contract-Release',
  },
  { rule: 'rename', pattern: /\bRENAME\b/i, message: 'RENAME gehört in ein Contract-Release' },
  {
    rule: 'truncate',
    pattern: /\bTRUNCATE\b/i,
    message: 'TRUNCATE gehört in ein Contract-Release',
  },
];

/** Kommentare entfernen (Zeilen- und Blockkommentare), Zeichenketten bleiben unberührt. */
export function stripComments(sql) {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split('\n')
    .map((line) => line.replace(/(^|\s)--.*$/, '$1'))
    .join('\n');
}

/** Anweisungen einer Drizzle-Migration (`--> statement-breakpoint` bzw. `;`). */
export function splitStatements(sql) {
  return stripComments(sql)
    .split(/-->\s*statement-breakpoint|;\s*(?:\n|$)/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const hasDefault = (definition) =>
  /\bDEFAULT\b|\bAUTO_INCREMENT\b|\bGENERATED\b|\bAS\s*\(/i.test(definition);

/** `ADD COLUMN`/`MODIFY`/`CHANGE`-Klauseln einer ALTER-TABLE-Anweisung. */
function columnClauses(statement) {
  const body = statement.replace(/^\s*ALTER\s+TABLE\s+`?[\w$]+`?\s*/i, '');
  // Auf oberster Ebene an Kommas trennen (nicht in Klammern/Zeichenketten).
  const parts = [];
  let depth = 0;
  let quote = null;
  let current = '';
  for (const char of body) {
    if (quote) {
      current += char;
      if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') quote = char;
    if (char === '(') depth++;
    if (char === ')') depth--;
    if (char === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
    } else current += char;
  }
  if (current.trim()) parts.push(current.trim());
  return parts.filter((p) =>
    /^(ADD\s+(COLUMN\s+)?(?!(CONSTRAINT|INDEX|KEY|UNIQUE|PRIMARY|FOREIGN|CHECK|FULLTEXT|SPATIAL)\b)|MODIFY\b|CHANGE\b)/i.test(
      p,
    ),
  );
}

/**
 * Prüft den SQL-Text einer Migration. Gibt eine Liste von Verstößen zurück
 * (`{ rule, statement, message }`); leer = in Ordnung. Contract-Migrationen sind ausgenommen.
 */
export function lintMigrationSql(sql) {
  if (CONTRACT_MARKER.test(sql)) return [];
  const violations = [];
  for (const statement of splitStatements(sql)) {
    const short = statement.replace(/\s+/g, ' ').slice(0, 140);
    for (const { rule, pattern, message } of FORBIDDEN) {
      // `DROP TRIGGER` ist bewusst nicht in der Liste; Trigger werden neu angelegt.
      if (pattern.test(statement)) violations.push({ rule, statement: short, message });
    }
    if (/^\s*ALTER\s+TABLE\b/i.test(statement)) {
      for (const clause of columnClauses(statement)) {
        const notNull = /\bNOT\s+NULL\b/i.test(clause);
        const isAdd = /^ADD\b/i.test(clause);
        if (notNull && !hasDefault(clause)) {
          violations.push({
            rule: 'not-null-without-default',
            statement: short,
            message: isAdd
              ? 'ADD COLUMN … NOT NULL braucht einen DEFAULT (alte App-Version kennt die Spalte nicht)'
              : 'Spalte auf NOT NULL ohne DEFAULT zu setzen gehört in ein Contract-Release',
          });
        }
      }
    }
  }
  return violations;
}

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** Dateien unter `drizzle/` zum Basisstand: `{ name → Inhalt }`; leer, wenn die Basis keine hatte. */
function filesAtBase(base, dir, cwd) {
  const result = new Map();
  let listing = '';
  try {
    listing = git(['ls-tree', '--name-only', base, `${dir}/`], cwd);
  } catch {
    return result;
  }
  for (const entry of listing.split('\n').filter(Boolean)) {
    if (!entry.endsWith('.sql') && !entry.endsWith('schema-meta.json')) continue;
    result.set(entry.slice(dir.length + 1), git(['show', `${base}:${entry}`], cwd));
  }
  return result;
}

const parseVersion = (v) =>
  String(v ?? '0.0.0')
    .split(/[.-]/)
    .slice(0, 3)
    .map(Number);
function versionGreater(a, b) {
  const [pa, pb] = [parseVersion(a), parseVersion(b)];
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  return false;
}

/**
 * @param {{ dir: string, cwd?: string, base?: string | null }} options
 * @returns {{ problems: { file: string, rule: string, message: string, statement?: string }[], checked: string[] }}
 */
export function lintMigrations({ dir, cwd = process.cwd(), base = null }) {
  const absolute = resolve(cwd, dir);
  const current = new Map(
    readdirSync(absolute)
      .filter((f) => f.endsWith('.sql'))
      .sort()
      .map((f) => [f, readFileSync(join(absolute, f), 'utf8')]),
  );
  const problems = [];
  const baseFiles = base ? filesAtBase(base, dir, cwd) : new Map();
  const checked = [];

  for (const [file, sql] of current) {
    const published = baseFiles.get(file);
    if (published !== undefined) {
      if (published !== sql) {
        problems.push({
          file,
          rule: 'immutable',
          message: 'Veröffentlichte Migrationen sind unveränderlich – neue Migration anlegen',
        });
      }
      continue;
    }
    checked.push(file);
    for (const v of lintMigrationSql(sql)) problems.push({ file, ...v });
  }
  for (const file of baseFiles.keys()) {
    if (file.endsWith('.sql') && !current.has(file)) {
      problems.push({
        file,
        rule: 'immutable',
        message: 'Veröffentlichte Migration wurde entfernt',
      });
    }
  }

  // Contract-Migration ⇒ minAppVersion muss gegenüber der Basis steigen.
  const contractFiles = checked.filter((f) => CONTRACT_MARKER.test(current.get(f) ?? ''));
  if (contractFiles.length && base) {
    const metaPath = join(absolute, 'schema-meta.json');
    const now = existsSync(metaPath)
      ? JSON.parse(readFileSync(metaPath, 'utf8')).minAppVersion
      : null;
    const before = baseFiles.has('schema-meta.json')
      ? JSON.parse(baseFiles.get('schema-meta.json')).minAppVersion
      : null;
    if (!now || (before && !versionGreater(now, before))) {
      problems.push({
        file: 'schema-meta.json',
        rule: 'contract-needs-min-app-version',
        message: `Contract-Migration (${contractFiles.join(', ')}) verlangt eine höhere minAppVersion als ${before ?? 'die Basis'}`,
      });
    }
  }
  return { problems, checked, contract: contractFiles };
}

function main(argv) {
  const args = { dir: 'drizzle', base: null, json: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dir') args.dir = argv[++i];
    else if (argv[i] === '--base') args.base = argv[++i];
    else if (argv[i] === '--json') args.json = true;
    else if (argv[i] === '--all') args.base = null;
    else throw new Error(`Unbekannte Option: ${argv[i]}`);
  }
  const result = lintMigrations(args);
  if (args.json) console.log(JSON.stringify(result));
  else {
    console.log(
      `Migrations-Lint: ${result.checked.length} neue Migration(en) geprüft${args.base ? ` (Basis ${args.base})` : ' (alle)'}.`,
    );
    for (const p of result.problems) {
      console.error(
        `::error file=${args.dir}/${p.file}::[${p.rule}] ${p.message}${p.statement ? ` — ${p.statement}` : ''}`,
      );
    }
  }
  process.exitCode = result.problems.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 2;
  }
}
