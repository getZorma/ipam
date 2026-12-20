# Vertrag: `scripts/migrate.mjs`

Stand: AP-00 · maschinenlesbar in `packages/updater-contract/src/migrate.ts` · getestet in
`tests/integration/migrate.test.ts`.

## Aufruf

```
node scripts/migrate.mjs [--status] [--json] [--lock-timeout <s>] [--dir <pfad>]
```

| Option               | Wirkung                                                                                                                 |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| _(ohne)_             | Spielt alle ausstehenden Migrationen ein, stellt die Adressräume sicher (Seed) und schreibt `system_state.schema_meta`. |
| `--status`           | Verändert nichts; gibt den Stand aus.                                                                                   |
| `--json`             | Genau ein JSON-Objekt auf stdout (Schema `migrateOutputSchema`).                                                        |
| `--lock-timeout <s>` | Wartezeit auf den Advisory-Lock, Standard 60 (`MIGRATE_LOCK_TIMEOUT`).                                                  |
| `--dir <pfad>`       | Migrationsverzeichnis, Standard `drizzle/` neben `scripts/`.                                                            |

## Verhalten

- **Idempotent:** Bereits eingespielte Migrationen werden übersprungen.
- **Lock:** `GET_LOCK('ipam_migrate:<datenbank>', <timeout>)` – parallele Läufe warten; der Lock hängt an der
  Verbindung und wird immer freigegeben.
- **Buchführung:** Tabelle `__drizzle_migrations` (kompatibel zu `drizzle-orm/mysql2/migrator`).
- **Schemaversion** = Anzahl eingespielter Migrationen (0 = leere Datenbank).
- **Zeichensatz:** Die Datenbank muss `utf8mb4` verwenden, sonst Abbruch mit Exit-Code 2.
- **Nicht transaktional:** MariaDB-DDL lässt sich nicht zurückrollen. Schlägt eine Migration
  fehl (Exit-Code 1), ist das Schema evtl. teilweise verändert → der Updater stellt das
  Pre-Update-Backup wieder her.
- **Abhängigkeiten:** nur `mysql2` – läuft im Standalone-Image ohne Build-Werkzeuge.
- In Produktion ruft ausschließlich der Updater-Job das Skript auf (Benutzer `ipam_migrate`).
  Die App migriert nie beim Start; in der Entwicklung darf `MIGRATE_ON_START=true` gelten.

## Ausgabe

- Protokoll auf **stderr** (`[migrate] …`).
- **stdout** ohne `--json`: `PENDING=<n>` und als letzte Zeile `SCHEMA_VERSION=<n>`.
- **stdout** mit `--json`:
  ```json
  {
    "ok": true,
    "schemaVersion": 2,
    "latestVersion": 2,
    "applied": ["0000_init", "0001_protection_triggers"],
    "pending": [],
    "ahead": false,
    "minAppVersion": "0.1.0",
    "newlyApplied": []
  }
  ```
  bzw. im Fehlerfall `{"ok":false,"exitCode":3,"error":"…"}`.

## Exit-Codes

| Code | Bedeutung                           | Datenbank verändert?         |
| ---- | ----------------------------------- | ---------------------------- |
| 0    | Erfolg (auch „bereits aktuell“)     | –                            |
| 1    | Migration fehlgeschlagen            | **möglicherweise** ⇒ Restore |
| 2    | Konfiguration/Verbindung fehlerhaft | nein                         |
| 3    | Advisory-Lock nicht erhalten        | nein                         |
| 4    | Datenbank ist neuer als die App     | nein                         |

## Konfiguration

Reihenfolge: `MIGRATE_DATABASE_URL` → `DATABASE_URL` → `DB_HOST`, `DB_PORT`, `DB_NAME` mit
`DB_MIGRATE_USER` + `DB_MIGRATE_PASSWORD_FILE` (Fallback `DB_USER` + `DB_PASSWORD_FILE`).

## Regeln für Migrationen

1. Schema in `src/server/db/schema/` ändern → `pnpm db:generate --name <name>` → SQL prüfen.
   Trigger, Seeds und Daten-Migrationen: `pnpm exec drizzle-kit generate --custom --name <name>`.
2. Anweisungen sind durch `--> statement-breakpoint` getrennt (ein Trigger = eine Anweisung).
3. **Expand/Contract:** Ein normales Release erweitert nur (neue Tabellen, neue Spalten nullable
   oder mit Default). `DROP`, `RENAME` und `NOT NULL` ohne Default gehören in ein
   Contract-Release (`db.contract = true` im Manifest, `drizzle/schema-meta.json` →
   `minAppVersion` erhöhen). Ein CI-Lint prüft das (AP-B9).
4. Schemaänderungen laufen über den Koordinator (geteilte Dateien).

## Health-Vertrag

`GET /api/health/ready` (AP-B5) meldet `schemaVersion` (aus `system_state.schema_meta`),
`expectedSchemaVersion` (Anzahl der Migrationen im Image) und `schemaCompatible`
(Schema `healthReadySchema` im Vertragspaket).
