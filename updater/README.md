# @zorma-ipam/updater

`ipamctl` und der Updater-Service von Zorma IPAM (Arbeitspaket **AP-B6**).

- Eine Implementierung der Update-Logik für beide Auslöser: Web-Updater (HTTP-API) und `setup.sh`.
- Verträge: [`packages/updater-contract`](../packages/updater-contract) (Zod-Schemata) und
  [`docs/contracts/ipamctl.md`](../docs/contracts/ipamctl.md) (CLI, Journal, Exit-Codes).
- Der Updater teilt mit der Web-App nur das Vertragspaket – nie Code aus `src/`.

```bash
pnpm --filter @zorma-ipam/updater dev -- version     # ipamctl aus dem Quelltext
pnpm --filter @zorma-ipam/updater build              # bündelt nach dist/ipamctl.mjs
pnpm --filter @zorma-ipam/updater test               # Unit-Tests (auch Teil von `pnpm test`)
TEST_DATABASE_URL=mysql://root:root@127.0.0.1:3307/ \
  pnpm --filter @zorma-ipam/updater test:integration # gegen MariaDB (Trigger, Wartungsmodus, Dump)
pnpm --filter @zorma-ipam/updater test:e2e           # Single-Node-Swarm in docker:dind (Container ipam-b6-dind)
```

## Aufbau

| Datei                                 | Inhalt                                                                                   |
| ------------------------------------- | ---------------------------------------------------------------------------------------- |
| `src/cli.ts`, `src/bin.ts`            | Befehle nach Vertrag + `audit-purge`                                                     |
| `src/trust/`                          | Ed25519 über die exakten Manifest-Bytes, Schlüssel (eingebettet + `nextKeys`), Allowlist |
| `src/journal.ts`                      | `state/jobs/<id>.jsonl`, `fsync` je Zeile, Wiederaufnahme nach Absturz                   |
| `src/lock.ts`                         | `state/job.lock` – ein Job zur Zeit, gehört dem Job (nicht dem Prozess)                  |
| `src/jobs/`                           | Schritt-Engine (`context.ts`), Abläufe (`flows.ts`), Swarm-Jobs (`launch.ts`), `job-run` |
| `src/backup/`                         | `mariadb-dump` → zstd → (age) → SHA-256 + Metadaten, Verifikation, Restore, Aufbewahrung |
| `src/server.ts`                       | HTTP-API: HMAC vor dem Routing, Nonce-Cache, feste Whitelist, strikte Körper             |
| `src/core.ts`                         | Fachlogik der API (`UpdaterApi`) und `ipamctl status`                                    |
| `src/docker/client.ts`                | `DockerClient` (Attrappe in Tests) bzw. Docker-CLI mit Argument-Arrays                   |
| `src/db.ts`                           | Wartungsmodus (`system_state`), Schema-Meta, Audit-Löschlauf (`@ipam_audit_purge`)       |
| `../deploy/docker/updater.Dockerfile` | Updater-Image mit `/bundle` (Build-Kontext: Repo-Root; Build-Arg `APP_VERSION`)          |
| `e2e/`                                | E2E-Test im dind: Fixture-Stack, App-Attrappe mit echtem `scripts/migrate.mjs`           |

## Wiederaufnahme

Jeder Schritt schreibt `step.started` → `step.succeeded|failed` ins Journal. Startet
`ipamctl job-run <id>` erneut (Absturz, Neustart des Job-Containers, Übergabe), gilt:

- erfolgreiche Schritte werden übersprungen (gespeicherte Daten wie `backupFile` werden übernommen),
- fehlgeschlagene Schritte werden **nicht** wiederholt – der Job setzt den Fehlerpfad fort
  (z. B. Restore nach fehlgeschlagener Migration, nie ein zweiter Migrationsversuch),
- begonnene, nicht beendete Schritte laufen erneut (alle idempotent; ein laufender
  Migrations-Job wird abgewartet statt neu gestartet).

Die Aufsicht (`serve` alle 15 s, `ipamctl` beim Verfolgen) startet einen beendeten Job-Container
mit unvollständigem Journal neu – höchstens 4×, danach `job.failed`.

**Installation:** Vor dem ersten Deploy existieren die Stack-Netze nicht. Der Install-Job
startet deshalb ohne Netz, rollt den Stack aus und übergibt vor der Health-Prüfung an einen
neuen Job-Container, der an `ipam_db_net`/`ipam_updater_net` hängt (Ereignis „Fortsetzung in
neuem Job-Container“).

## Exit-Codes (zusätzlich zu `IPAMCTL_EXIT`)

- Sauber abgebrochenes Update/Rollback nach dem Preflight (z. B. `pull_images`, Backup,
  Migration mit „unverändert“-Exit) ⇒ **6** (`FAILED_ROLLED_BACK`): Die bisherige Version läuft.
- `audit-purge` mit `AUDIT_RETENTION_DAYS=0` ⇒ **8** (`NOOP`).

## Vertrag mit dem Stack (AP-B5) und `setup.sh` (AP-B7)

**Variablen für `deploy/stack.yml`** – `ipamctl` ruft `docker stack deploy --prune
--with-registry-auth` mit dem Inhalt von `config/ipam.env` plus:

| Variable             | Bedeutung                                                    |
| -------------------- | ------------------------------------------------------------ |
| `IPAM_IMAGE_APP`     | App-Image mit Digest (auch für Migrations-Job)               |
| `IPAM_IMAGE_UPDATER` | Updater-Image mit Digest (Dienste `updater` und `backup`)    |
| `IPAM_IMAGE_PROXY`   | Caddy mit Digest                                             |
| `IPAM_IMAGE_MARIADB` | MariaDB mit Digest                                           |
| `IPAM_VERSION`       | Release-Version (für `backup`-Dienst: Backup-Metadaten)      |
| `IPAM_HOME`          | Host-Pfad, z. B. `/opt/zorma-ipam`                           |
| `APP_REPLICAS`       | `0` während `start_db` der Installation, sonst Konfiguration |

Erwartungen an die Stack-Datei (Beispiel: `e2e/stack.yml`):

- Stack-Name `ipam`, Dienste `app`, `mariadb`, `updater`, `backup`, `proxy`; Netze `db_net`
  und `updater_net` (⇒ `ipam_db_net`, `ipam_updater_net`).
- `app.deploy.replicas: ${APP_REPLICAS:-1}`.
- `updater`: Kommando `serve`, Port 9000 (nur `updater_net`), Socket, Binds
  `${IPAM_HOME}/state` (rw), `${IPAM_HOME}/backups` (ro, für `GET /v1/backups`),
  `${IPAM_HOME}/config` (ro) **jeweils unter demselben Pfad im Container**, Secret
  `ipam_updater_token` → `UPDATER_TOKEN_FILE`, Placement `node.role == manager`.
- `backup`: Kommando `backup-scheduler`, Netz `db_net`, Bind `${IPAM_HOME}/backups` (rw),
  `${IPAM_HOME}/config` (ro), Umgebung `IPAM_VERSION=${IPAM_VERSION}`, `DB_HOST=mariadb`,
  Secret Migrationspasswort → `DB_MIGRATE_PASSWORD_FILE` (Dump und Audit-Löschlauf laufen als
  `ipam_migrate`); **kein** Socket.
- Docker-Configs (Caddyfile, MariaDB) lesen aus `${IPAM_BUNDLE_DIR:-/bundle}` – `ipamctl` speichert je Release nur `stack.yml`, das restliche Bundle liegt im Updater-Image der Version (`deploy/docker/updater.Dockerfile`).
- Das App-Image hat kein `ENTRYPOINT`, das Argumente verschluckt: Der Migrations-Job startet
  `node scripts/migrate.mjs --json` (`MIGRATE_COMMAND`).

**Swarm-Secrets**, die Jobs einbinden: `ipam_db_migrate_password_v1` (anpassbar über
`IPAM_SECRET_DB_MIGRATE` in `ipam.env`) → `/run/secrets/db_migrate_password`.

**Weitere Variablen (`ipam.env`, optional):** `IPAM_APP_HEALTH_URL` (Standard
`http://ipam_app:3000/api/health/ready`), `IPAM_DEPLOY_TIMEOUT`/`IPAM_VERIFY_TIMEOUT`/
`IPAM_MIGRATE_TIMEOUT`/`IPAM_DB_TIMEOUT` (Sekunden), `IPAM_MIN_FREE_BYTES`,
`IPAM_RESOLVE_IMAGE`, `BACKUP_*`, `AUDIT_RETENTION_DAYS`.

**Aufruf aus `setup.sh`:**

```bash
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock -v "$IPAM_HOME:$IPAM_HOME" \
  -e IPAM_HOME="$IPAM_HOME" ghcr.io/getzorma/ipam-updater@sha256:… \
  update --manifest "$IPAM_HOME/incoming/release.json" --signature "$IPAM_HOME/incoming/release.json.sig"
```

`ipamctl` startet daraus den Swarm-Job `ipam-job-<id>` mit dem Updater-Image der Zielversion,
gibt das Journal live aus (`--json`: JSON-Zeilen) und endet mit dem Exit-Code nach
`IPAMCTL_EXIT`. `restore <datei> [--identity <age-schlüssel>]` gibt es nur hier.

## Sicherheit

- Manifest: Signatur über die exakten Bytes vor jedem Parsen; Schema strikt; je Dienst genau ein
  erlaubtes Repository (`ghcr.io/getzorma/ipam-app|ipam-updater`, `docker.io/library/caddy|mariadb`),
  nur Digests; Versionspfad/Kanal über `checkUpgrade()`; Docker-Version. Abgelaufene Schlüssel
  (`validUntil`) zählen nicht.
- Eingebettete Schlüssel: `keys/trusted-keys.json` (füllt AP-B9). Test-Builds ersetzen sie zur
  **Build-Zeit** (`IPAM_TRUSTED_KEYS_JSON`), nie zur Laufzeit.
- API: HMAC vor dem Routing, ±60 s, Nonce nur einmal (Cache lehnt bei Überlauf ab statt zu
  verdrängen), feste Routen, keine Query-Parameter außer `since`/`wait`, strikte Körper,
  Auslöser muss `via: web` sein, Fehler ohne interne Details.
- Prozesse nur mit Argument-Arrays; Docker-Parameter zusätzlich gegen strenge Muster geprüft.
  DB-Passwörter nur über Optionsdateien (0600, temporär) – nie in Argumenten.
- Journal und Logs laufen durch `redact()`; gelesene Secrets werden registriert und maskiert.
