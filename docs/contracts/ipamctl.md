# Vertrag: `ipamctl`, Job-Journal und Updater-API

Stand: AP-00 · maschinenlesbar in `packages/updater-contract/src/` (`cli.ts`, `journal.ts`,
`api.ts`, `manifest.ts`, `state.ts`, `health.ts`, `migrate.ts`, `hmac.ts`).
Beteiligte: **B6** (`ipamctl`, Updater-Service), **B7** (`setup.sh`), **B8** (Web-Updater),
**B9** (Release-Pipeline), **B5** (Stack, Health).

Grundsatz: Es gibt **genau eine Implementierung** der Update-Logik – `ipamctl` im Updater-Image.
Web-Updater und `setup.sh` sind nur zwei Auslöser. Der Updater verifiziert Manifeste selbst;
die Web-App hat keinen Docker-Socket und ist nur Bote.

## 1. Aufruf

```
ipamctl <befehl> [optionen]
```

Allgemeine Optionen (für alle Befehle):

| Option               | Bedeutung                                                                              |
| -------------------- | -------------------------------------------------------------------------------------- |
| `--ipam-home <pfad>` | Host-Verzeichnis, Standard `IPAM_HOME` bzw. `/opt/zorma-ipam`                          |
| `--json`             | stdout enthält ausschließlich JSON-Zeilen (Journal-Ereignisse bzw. ein Ergebnisobjekt) |
| `--yes`              | Rückfragen überspringen                                                                |
| `--dry-run`          | Nur Preflight ausführen und den Plan ausgeben, nichts verändern                        |

### Befehle

| Befehl             | Optionen                                         | Wirkung                                                                                                               | Auslöser                                  |
| ------------------ | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `install`          | `--manifest <datei> --signature <datei>`         | Erstinstallation: Images ziehen → DB starten → Migration → Stack deployen → Health                                    | `setup.sh install`                        |
| `update`           | `--manifest <datei> --signature <datei>`         | Update-Ablauf B §3.4 (Schritte 0–7)                                                                                   | `setup.sh update`, Updater-API            |
| `rollback`         | –                                                | Zurück auf `state/previous.json`: reversibles Release ⇒ nur Images; Contract-Release ⇒ Restore des Pre-Update-Backups | `setup.sh rollback`, Updater-API          |
| `backup`           | `--kind manual\|scheduled`                       | `mariadb-dump --single-transaction --routines --triggers` → zstd (→ age) → `backups/` + Metadaten                     | `setup.sh backup`, Updater-API, Scheduler |
| `restore`          | `<datei>`                                        | Prüfsumme → App auf 0 → Sicherheits-Dump → Import → passendes Release deployen → Health                               | **nur** `setup.sh restore`                |
| `status`           | –                                                | Installierte Version, laufender/letzter Job, Vorversion, letztes Backup (Schema `statusResponseSchema`)               | `setup.sh status`                         |
| `verify-manifest`  | `--manifest <datei> --signature <datei>`         | Nur Signatur-, Schema-, Registry- und Versionspfad-Prüfung                                                            | `setup.sh`, CI                            |
| `serve`            | `--listen <addr:port>` (Standard `0.0.0.0:9000`) | Updater-Service: HTTP-API aus Abschnitt 4                                                                             | Stack-Service `updater`                   |
| `backup-scheduler` | –                                                | Geplante Backups nach `BACKUP_CRON`, Aufbewahrung `BACKUP_RETENTION_*`; **ohne** Docker-Socket                        | Stack-Service `backup`                    |
| `job-run`          | `<jobId>`                                        | Interner Einstieg des Swarm-Jobs `ipam-job-<jobId>` (führt den vorbereiteten Job aus)                                 | `ipamctl` selbst                          |
| `version`          | –                                                | Version des Updater-Images                                                                                            | –                                         |
| `audit-purge`      | `[--days N]`                                     | DELETE auf `audit_log` mit `@ipam_audit_purge` als `ipam_migrate`; Standard `AUDIT_RETENTION_DAYS` (0 ⇒ Exit 8 NOOP)  | Stack-Service `backup`                    |

Nicht Teil von `ipamctl`: Konfigurations- und Kanaländerungen, `reset-admin`, `export-keys`,
`uninstall` – das erledigt `setup.sh` direkt (B7).

### Ausführung als Swarm-Job

`install`, `update`, `rollback`, `backup` (manuell) und `restore` laufen als eigenständiger
Swarm-Job **außerhalb des Stacks**:

- Name `ipam-job-<jobId>`, `--mode replicated-job`, Image = Updater der **Zielversion** per Digest
  (bei `backup`/`rollback`: der installierten Version).
- Mounts: `/var/run/docker.sock`, `<IPAM_HOME>/state`, `<IPAM_HOME>/backups`,
  `<IPAM_HOME>/config` (nur lesend); Secrets: DB-Root- und Migrations-Passwort.
- Dadurch darf `docker stack deploy` den `updater`-Service selbst ersetzen, und jedes Release
  bringt seine eigene Update-Logik mit. `setup.sh` startet den Job genauso wie der
  Updater-Service – ein Update funktioniert auch, wenn App oder Updater-Service defekt sind.
- Prozesse werden nur mit Argument-Arrays gestartet, nie über Shell-Interpolation.

## 2. Exit-Codes (`IPAMCTL_EXIT`)

| Code | Name                 | Bedeutung                                          | Zustand                     |
| ---- | -------------------- | -------------------------------------------------- | --------------------------- |
| 0    | `OK`                 | Erfolg                                             | –                           |
| 1    | `ERROR`              | Unerwarteter Fehler                                | unbestimmt – Journal prüfen |
| 2    | `USAGE`              | Falscher Aufruf/Konfiguration                      | unverändert                 |
| 3    | `PREFLIGHT_FAILED`   | Docker-Version, Manager-Node, Plattenplatz, DB …   | unverändert                 |
| 4    | `MANIFEST_REJECTED`  | Signatur, Kanal, Versionspfad oder Registry        | unverändert                 |
| 5    | `BUSY`               | Ein anderer Job läuft (`state/job.lock`)           | unverändert                 |
| 6    | `FAILED_ROLLED_BACK` | Fehlgeschlagen, automatisches Rollback erfolgreich | Vorversion läuft            |
| 7    | `FAILED_UNRECOVERED` | Fehlgeschlagen **und** Rollback fehlgeschlagen     | manuelles Eingreifen        |
| 8    | `NOOP`               | Nichts zu tun (z. B. bereits aktuell)              | unverändert                 |

`setup.sh` reicht diese Codes unverändert durch.

## 3. Job-Journal

Jeder Job schreibt eine JSON-Zeile je Ereignis nach `<IPAM_HOME>/state/jobs/<jobId>.jsonl`
(Schema `journalEventSchema`). Dasselbe Format liefern `ipamctl --json` auf stdout, die
Updater-API (`GET /v1/jobs/:id/events`) und der SSE-Stream der Web-App.

- **Job-ID:** `<art>-<YYYYMMDD>T<HHMMSS>Z-<6 Zeichen>` mit Art `ins`, `upd`, `bak`, `rbk`, `rst`,
  z. B. `upd-20261219T101500Z-ab12cd`.
- **`seq`** zählt je Job ab 1 – Grundlage von `?since=` und SSE-`Last-Event-ID`.
- **Ereignisse:** `job.started` · `step.started` · `step.succeeded` · `step.skipped` ·
  `step.failed` · `log` · `job.succeeded` · `job.failed` · `job.rolled_back`.
  Die letzten drei beenden das Journal.
- **Schritte** (`JOB_PLAN`):

  | Job        | Schritte                                                                                                 |
  | ---------- | -------------------------------------------------------------------------------------------------------- |
  | `update`   | `preflight` → `pull_images` → `maintenance_on` → `backup` → `migrate` → `deploy` → `verify` → `finalize` |
  | Fehlerpfad | `restore_db` (nach fehlgeschlagener Migration) · `redeploy_previous` · `maintenance_off`                 |
  | `install`  | `preflight` → `pull_images` → `start_db` → `migrate` → `deploy` → `verify` → `finalize`                  |
  | `backup`   | `preflight` → `backup` → `finalize`                                                                      |
  | `rollback` | `preflight` → `maintenance_on` → `redeploy_previous` (bzw. `restore_db`) → `verify` → `finalize`         |
  | `restore`  | `preflight` → `scale_down` → `safety_backup` → `restore_db` → `deploy` → `verify` → `finalize`           |

- Jeder Schritt ist **idempotent**; Logzeilen enthalten nie Secrets, Tokens oder Passwörter.
- Beispiel:
  ```json
  {"seq":1,"ts":"2026-12-19T10:15:00.000Z","jobId":"upd-20261219T101500Z-ab12cd","type":"job.started","kind":"update","fromVersion":"1.2.0","toVersion":"1.3.0","requestedBy":{"via":"web","userId":1,"label":"Anna Admin"}}
  {"seq":2,"ts":"2026-12-19T10:15:00.120Z","jobId":"upd-20261219T101500Z-ab12cd","type":"step.started","step":"preflight"}
  {"seq":3,"ts":"2026-12-19T10:15:01.900Z","jobId":"upd-20261219T101500Z-ab12cd","type":"step.succeeded","step":"preflight"}
  ```

### Fehlerbehandlung je Schritt (B §3.4)

| Schritt                    | Bei Fehler                                                                                                                                                                         |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `preflight`, `pull_images` | Abbruch, nichts verändert (`job.failed`, `clean: true`)                                                                                                                            |
| `maintenance_on`, `backup` | Wartung aus, Abbruch (`clean: true`)                                                                                                                                               |
| `migrate`                  | Exit-Code des Skripts auswerten (`MIGRATE_EXIT_UNCHANGED` ⇒ kein Restore nötig); sonst `restore_db` aus dem Pre-Update-Backup, Wartung aus ⇒ `job.rolled_back` (`method: restore`) |
| `deploy`, `verify`         | Swarm-Auto-Rollback + `redeploy_previous`; bei Contract-Release zusätzlich `restore_db` ⇒ `job.rolled_back`                                                                        |
| `finalize`                 | `previous.json`/`current.json` schreiben, Wartung aus, alte Images aufräumen (Vorgänger bleibt)                                                                                    |

## 4. Zustandsdateien

```
<IPAM_HOME>/
  config/ipam.env                  Konfiguration (0600)
  state/current.json               installiertes Release        (installedReleaseSchema)
  state/previous.json              Vorgänger                    (installedReleaseSchema)
  state/releases/<version>/        stack.yml, release.json, release.json.sig
  state/jobs/<jobId>.jsonl         Job-Journale
  state/job.lock                   ein Job zur Zeit
  backups/<datei>.sql.zst[.age]    Dumps
  backups/<datei>.meta.json        Metadaten                    (backupMetaSchema)
```

Wartungsmodus: `ipamctl` schreibt `system_state.state_key = 'maintenance'` per SQL
(`maintenanceStateSchema`); die App lehnt dann Schreibzugriffe mit 503 `maintenance` ab,
Lesen bleibt möglich.

## 5. Release-Manifest und Signatur

- `release.json` nach `releaseManifestSchema`: `schema`, `version`, `channel`, `publishedAt`,
  `images` (**mit `@sha256:`-Digest**, Dienste `app`, `updater`, `proxy`, `mariadb`),
  `minUpgradeFrom`, `minDockerVersion`, `db { schemaVersion, reversible, contract }`,
  `securityFix`, `changelog`, optional `nextKeys`.
- `release.json.sig`: Ed25519-Signatur (detached, Base64) über die **exakten Bytes** von
  `release.json`. Das Manifest wird deshalb überall als unveränderter Text weitergereicht und
  erst nach der Signaturprüfung geparst.
- Öffentliche Schlüssel (primär + Offline-Reserve) sind in Updater-Image **und** `setup.sh`
  eingebettet; Schlüsselwechsel über vom alten Schlüssel signiertes `nextKeys`.
- Der Updater prüft: Signatur → Schema → Registry-Allowlist (`IMAGE_ALLOWLIST`:
  `ghcr.io/getzorma/ipam-*`, offizielle Images von Caddy und MariaDB) → `checkUpgrade()`
  (Kanal, `version > current`, `minUpgradeFrom <= current`) → Docker-Version.
- Kanal-Index `channels/<kanal>.json` (`channelIndexSchema`) ist nicht signiert und dient nur
  der Auswahl; `planUpgradePath()` liefert nötige Zwischenversionen.
- Images: öffentlich auf `ghcr.io/getzorma/ipam-app` und `ghcr.io/getzorma/ipam-updater`.

## 6. Updater-HTTP-API

Nur im internen Netz `updater_net`, Port 9000. Jede Anfrage trägt die HMAC-Header
`x-ipam-timestamp`, `x-ipam-nonce`, `x-ipam-signature` (`signRequest`/`verifyRequest`,
Secret `ipam_updater_token`, Toleranz ±60 s, Nonce nur einmal gültig).

| Methode | Pfad                  | Body / Query                                                    | Antwort                                     |
| ------- | --------------------- | --------------------------------------------------------------- | ------------------------------------------- |
| GET     | `/v1/status`          | –                                                               | `statusResponseSchema`                      |
| POST    | `/v1/updates`         | `startUpdateRequestSchema` `{manifest, signature, requestedBy}` | 202 `{jobId}`                               |
| GET     | `/v1/jobs`            | –                                                               | `listJobsResponseSchema`                    |
| GET     | `/v1/jobs/:id`        | –                                                               | `jobDetailSchema`                           |
| GET     | `/v1/jobs/:id/events` | `?since=<seq>&wait=<s>`                                         | `jobEventsResponseSchema`                   |
| GET     | `/v1/backups`         | –                                                               | `listBackupsResponseSchema` (nur Metadaten) |
| POST    | `/v1/backups`         | `startBackupRequestSchema`                                      | 202 `{jobId}`                               |
| POST    | `/v1/rollback`        | `rollbackRequestSchema`                                         | 202 `{jobId}`                               |

Fehler: `updaterErrorResponseSchema` mit Code aus `UPDATER_ERROR_CODES` und HTTP-Status aus
`UPDATER_ERROR_STATUS` (z. B. 409 `busy`, 403 `manifest_signature_invalid`).

**Whitelist:** Es gibt nur diese Aktionen – keine freien Parameter für Images, Befehle, Mounts
oder Service-Namen. Schlimmster Fall bei vollständig kompromittierter Web-App: ein Update auf ein
gültig signiertes neueres Release, ein Backup oder das Rollback auf die Vorversion.

## 7. App-Seite (B8)

- `updaterClient` (`src/server/updater-client`) implementiert `UpdaterApi`.
- `updateService` lädt Kanal-Index, Manifest und Signatur von `UPDATE_MANIFEST_BASE_URL`
  (feste Hosts, kein SSRF) und reicht sie durch. Start nur mit Recht `system.update`, nie per
  API-Token, Re-Auth ≤ 5 min (`UPDATE_REAUTH_MINUTES`) und Eintippen der Zielversion.
- Fortschritt: `GET /api/admin/system/updates/jobs/[id]/stream` (SSE, `id:` = `seq`); der Client
  verbindet sich mit `Last-Event-ID` neu, weil die App während des Rolling Updates wechselt.

## 8. Weitere Skripte im App-Image

| Skript                     | Vertrag                                                                                                                                                                                        | Besitzer |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| `scripts/migrate.mjs`      | [migrate.md](migrate.md)                                                                                                                                                                       | AP-00    |
| `scripts/create-admin.mjs` | `--email --name [--password-file] [--json]`; legt den ersten **lokalen** Superadmin an bzw. erzeugt einen neuen Einmal-Link (`reset-admin`); Ausgabe `{"ok":true,"userId":1,"inviteLink":"…"}` | AP-B3    |
| `scripts/healthcheck.mjs`  | Exit 0, wenn `GET /api/health/live` 200 liefert                                                                                                                                                | AP-B5    |
