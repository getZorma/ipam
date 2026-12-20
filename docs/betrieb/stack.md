# Betrieb: Images, Stack, Proxy, Datenbank

Stand: AP-B5 · Dateien: `deploy/stack.yml`, `deploy/docker/{app,updater}.Dockerfile`,
`deploy/caddy/Caddyfile`, `deploy/mariadb/**`, `src/app/api/health/**`, `scripts/healthcheck.mjs`.
Eingesetzt wird der Stack von `ipamctl` (siehe [docs/contracts/ipamctl.md](../contracts/ipamctl.md)),
nie von Hand. Installation für Anwender: [installation.md](../installation.md).

Prüfung ohne Swarm: `deploy/validate.sh` (`docker stack config`, `caddy validate` je TLS-Modus, shellcheck).

## Images

| Image                           | Dockerfile                         | Inhalt                                                                                                                                                            |
| ------------------------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ghcr.io/getzorma/ipam-app`     | `deploy/docker/app.Dockerfile`     | Next.js `standalone`, non-root (uid 10001), read-only-fähig; `drizzle/`, `scripts/{migrate,create-admin,healthcheck}.mjs`. Kein Docker-Socket, keine Build-Tools. |
| `ghcr.io/getzorma/ipam-updater` | `deploy/docker/updater.Dockerfile` | `ipamctl` (Bundle `/opt/ipamctl/ipamctl.mjs`), Docker-CLI, `mariadb-client`, `zstd`, `age`; **`/bundle`** mit `stack.yml`, `caddy/`, `mariadb/` der Version.      |

Bauen (Kontext = Repository-Root): `docker build -f deploy/docker/app.Dockerfile --build-arg APP_VERSION=1.2.3 .`
`APP_VERSION` landet im Label und in der Umgebung; `/api/health/ready` meldet sie. Die Release-
Pipeline (AP-B9) baut Multi-Arch und pinnt die Digests im signierten Manifest.

`node scripts/migrate.mjs --status` läuft im App-Image (der Build prüft, dass `mysql2` auffindbar ist).

## Dienste und Netze

| Dienst    | Image              | Netze                               | Besonderheiten                                                                                                     |
| --------- | ------------------ | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `proxy`   | Caddy (Manifest)   | `edge_net`                          | 80/443 (+443/udp) im Modus `host` (echte Client-IP); blockt `/api/health/*` mit 404; `stop-first`                  |
| `app`     | `ipam-app`         | `edge_net`, `db_net`, `updater_net` | `read_only`, `cap_drop: ALL`, non-root, tmpfs `/tmp` + `/app/.next/cache`; Rolling Update `start-first` + Rollback |
| `mariadb` | MariaDB (Manifest) | `db_net`                            | Volume `db_data`; Placement `node.labels.ipam.db == true`; `stop-first`; Healthcheck `healthcheck.sh`              |
| `updater` | `ipam-updater`     | `updater_net`                       | `ipamctl serve`; Docker-Socket; nur Manager; kein Port, kein Internet                                              |
| `backup`  | `ipam-updater`     | `db_net`                            | `ipamctl backup-scheduler`; **ohne Socket**; bekommt nur das Migrations-Passwort                                   |

`edge_net` hat Ausgang (ACME, SMTP, Entra), `db_net` und `updater_net` sind `internal`;
`updater_net` ist verschlüsselt. Logging: `json-file`, 10 MB × 5. Migrationen laufen **nicht** als
Dienst, sondern als einmaliger Swarm-Job von `ipamctl` im Netz `ipam_db_net`.

## Variablen der `stack.yml`

`ipamctl` setzt sie beim `docker stack deploy` aus `<IPAM_HOME>/config/ipam.env` und dem Manifest.

| Variable                                                                                    | Pflicht | Standard                              | Zweck                                                 |
| ------------------------------------------------------------------------------------------- | ------- | ------------------------------------- | ----------------------------------------------------- |
| `IPAM_VERSION`                                                                              | ja      | –                                     | Release-Version; Namensbestandteil der Docker-Configs |
| `IPAM_IMAGE_APP`, `IPAM_IMAGE_UPDATER`, `IPAM_IMAGE_PROXY`, `IPAM_IMAGE_MARIADB`            | ja      | –                                     | Image-Referenzen (im Manifest mit `@sha256:`-Digest)  |
| `IPAM_HOME`                                                                                 | ja      | –                                     | Host-Verzeichnis mit `config/`, `state/`, `backups/`  |
| `IPAM_DOMAIN`                                                                               | ja      | –                                     | Hostname ohne Schema (Caddy-Site)                     |
| `BASE_URL`                                                                                  | ja      | –                                     | Öffentliche URL (Cookies, Origin-Check, Mail-Links)   |
| `TLS_MODE`, `ACME_EMAIL`                                                                    | –       | `acme`, leer                          | siehe „TLS-Modi“; `ACME_EMAIL` ist bei `acme` Pflicht |
| `IPAM_HTTP_PORT`, `IPAM_HTTPS_PORT`                                                         | –       | `80`, `443`                           | veröffentlichte Host-Ports (Tests, Sonderfälle)       |
| `IPAM_SECRETS_VERSION`                                                                      | –       | `v1`                                  | Suffix der Secret-Namen (Rotation)                    |
| `APP_REPLICAS`                                                                              | –       | `1`                                   | Anzahl App-Tasks (Sessions liegen in der DB)          |
| `TRUST_PROXY_HOPS`, `LOG_LEVEL`, `DB_NAME`, `DB_USER`, `DB_POOL_SIZE`                       | –       | `1`, `info`, `ipam`, `ipam_app`, `10` | App/DB                                                |
| `SESSION_*`, `AUTH_PASSWORD_MIN_LENGTH`, `AUTH_HIBP_CHECK`                                  | –       | siehe `.env.example`                  | Sitzungen, Passwortregeln                             |
| `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_JIT_DEFAULT_ROLE`, `ENTRA_DOMAIN_HINTS`        | –       | leer                                  | Entra ist optional; leer = nur lokaler Login          |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_FROM`, `SMTP_SECURITY`                         | –       | leer, `587`, leer, leer, `starttls`   | Mail; `SMTP_SECURITY = none \| starttls \| tls`       |
| `UPDATE_CHANNEL`, `UPDATE_CHECK_ENABLED`, `UPDATE_MANIFEST_BASE_URL`                        | –       | `stable`, `true`, Projekt-URL         | Updater                                               |
| `BACKUP_CRON`, `BACKUP_RETENTION_DAILY`, `BACKUP_RETENTION_WEEKLY`, `BACKUP_AGE_RECIPIENTS` | –       | `0 2 * * *`, `14`, `8`, leer          | Backups                                               |
| `AUDIT_RETENTION_DAYS`                                                                      | –       | `0`                                   | Aufbewahrung; `0` = unbegrenzt                        |
| `DB_MIGRATE_USER`                                                                           | –       | `ipam_migrate`                        | Benutzer des Backup-Dienstes                          |

## Secrets

Extern, von `setup.sh` einmalig angelegt: Name `ipam_<name>_<IPAM_SECRETS_VERSION>` (Standard `_v1`).
Im Container liegen sie unter `/run/secrets/<name>`; die App liest sie über `*_FILE`.

| `<name>`              | Verwendung                                                                 |
| --------------------- | -------------------------------------------------------------------------- |
| `db_root_password`    | MariaDB-Root (Dienst `mariadb`; Jobs `restore`/Rechte-Sync)                |
| `db_app_password`     | `ipam_app` (App; Init der DB)                                              |
| `db_migrate_password` | `ipam_migrate` (Migrations-Job, `backup`-Dienst; Init der DB)              |
| `app_secret_key`      | Cookie-/Action-Schlüssel (HKDF)                                            |
| `app_encryption_key`  | Keyring für TOTP-/Entra-/VPN-Secrets (**getrennt sichern**, `export-keys`) |
| `updater_token`       | HMAC-Secret App ⇄ Updater                                                  |
| `smtp_password`       | optional                                                                   |
| `entra_client_secret` | optional                                                                   |
| `tls_cert`, `tls_key` | nur `TLS_MODE=custom`                                                      |

Optionale Secrets ohne Wert legt `setup.sh` mit einem einzelnen Zeilenumbruch an (Docker verbietet
leere Secrets); die App trimmt und behandelt sie als „nicht gesetzt“.

## TLS-Modi (`TLS_MODE`)

| Modus      | Verhalten                                                                                                    |
| ---------- | ------------------------------------------------------------------------------------------------------------ |
| `acme`     | Let's Encrypt (HTTP-01/TLS-ALPN); Ports 80/443 müssen aus dem Internet erreichbar sein; `ACME_EMAIL`.        |
| `custom`   | Zertifikat und Schlüssel (PEM, Kette im Zertifikat) aus den Secrets `ipam_tls_cert`/`ipam_tls_key`.          |
| `internal` | Interne Caddy-CA (selbstsigniert), für Tests und isolierte Netze.                                            |
| `off`      | Nur HTTP auf Port 80, kein HSTS – hinter einem vorgelagerten TLS-Terminator (`BASE_URL` bleibt `https://…`). |

Alle Modi außer `off` setzen HSTS und leiten HTTP auf HTTPS um. `/api/health/*` liefert von außen 404.

## Datenbank

- Konfiguration `deploy/mariadb/ipam.cnf` (utf8mb4, UTC, strikter `sql_mode`, `skip-name-resolve`, kein Binlog).
- **Beim ersten Start** legt `deploy/mariadb/init/10-ipam-users.sh` die Datenbank und die Benutzer an:
  `ipam_migrate` mit allen Rechten auf `ipam.*` (`WITH GRANT OPTION`), `ipam_app` zunächst **ohne** Rechte.
- **Tabellenrechte von `ipam_app`** setzt `deploy/mariadb/sync-grants.sh` (im Updater-Image: `/bundle/mariadb/sync-grants.sh`, ausgeführt vom Stack-Dienst `dbgrants`):
  `SELECT, INSERT, UPDATE, DELETE` je Tabelle, auf `audit_log` nur `SELECT, INSERT`, auf
  `__drizzle_migrations` nur `SELECT`. MariaDB kennt keine Teil-Rücknahme eines Datenbankrechts,
  deshalb gibt es je Tabelle ein Recht – das Skript muss nach jeder Migration laufen (Dienst `dbgrants`), ist idempotent und räumt zu weit gefasste Rechte wieder ab.
  Umgebung: `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_APP_USER`, `DB_ADMIN_USER` (Standard `root`; im Stack-Job `ipam_migrate`), `DB_ADMIN_PASSWORD_FILE`.
- Der Audit-Löschlauf (`ipamctl audit-purge`) nutzt `ipam_migrate` (`DELETE` + `@ipam_audit_purge = 1`).

## Stack-Vertrag mit `ipamctl` (AP-B6)

Maßgeblich ist [updater/README.md](../../updater/README.md) „Vertrag mit dem Stack“; `stack.yml` hält ihn ein:

- **Variablen:** `ipamctl` ruft `docker stack deploy --prune --with-registry-auth` mit dem Inhalt von
  `config/ipam.env` plus `IPAM_IMAGE_APP|UPDATER|PROXY|MARIADB`, `IPAM_VERSION`, `IPAM_HOME` und `APP_REPLICAS`
  (`${APP_REPLICAS:-1}`; `0` während `start_db` der Installation). Alles andere muss aus `ipam.env` kommen
  oder einen Standard haben – `setup.sh` schreibt deshalb u. a. `IPAM_DOMAIN`, `BASE_URL`, `TLS_MODE`,
  `IPAM_SECRETS_VERSION` und `IPAM_SECRET_DB_MIGRATE` dorthin (keine Dateipfade zu Secrets).
- **Binds** `state/` (rw), `backups/` (im Dienst `updater` ro) und `config/` (ro) liegen im Container unter
  demselben Pfad wie auf dem Host; der Dienst `backup` bindet `backups/` (rw) und `config/` (ro), bekommt
  `IPAM_VERSION` und das Migrationspasswort, hat **keinen** Socket und führt nach jedem geplanten Backup den
  Audit-Löschlauf aus (`AUDIT_RETENTION_DAYS`, Standard `0` = nie).
- **Docker-Configs** (Caddyfile, `ipam.cnf`, Init-Skript) liest die CLI aus `${IPAM_BUNDLE_DIR:-/bundle}` – im
  Job-Container ist das `/bundle` des Updater-Images der Zielversion. `ipamctl` legt je Release nur `stack.yml`
  unter `state/releases/<version>/` ab; `setup.sh config` entpackt das Bundle des installierten Releases nach
  `state/releases/<version>/bundle/` und setzt `IPAM_BUNDLE_DIR` entsprechend.
- **Swarm-Secrets:** `ipam_<name>_<IPAM_SECRETS_VERSION>` (Standard `v1`); das Migrationspasswort für Jobs
  steht in `IPAM_SECRET_DB_MIGRATE` (`ipam_db_migrate_password_v1`) → `/run/secrets/db_migrate_password`.
- **Tabellenrechte:** Der Dienst `dbgrants` (Updater-Image, Benutzer `ipam_migrate`) führt `sync-grants.sh` im
  Dauerbetrieb aus (`SYNC_INTERVAL=5`): Neue Tabellen nach einer Migration erhalten binnen Sekunden ihre Rechte,
  unabhängig von der Reihenfolge der Deploy-Schritte; `audit_log` bleibt `SELECT, INSERT`.
- **App-Image:** kein `ENTRYPOINT`, das Argumente verschluckt; der Migrations-Job startet
  `node scripts/migrate.mjs --json`.
- **Updater-Image:** Einstieg `tini -- ipamctl`, Standardbefehl `serve`; das Image trägt den öffentlichen
  Schlüsselsatz aus `updater/keys/trusted-keys.json` (Test-Builds: Build-Arg `IPAM_TRUSTED_KEYS_JSON`). Genau
  ein Dockerfile: `deploy/docker/updater.Dockerfile` (Build-Arg `APP_VERSION`).

Health-Verifikation: `ipamctl` ruft `http://ipam_app:3000/api/health/ready` aus einem Job im Stack-Netz auf – nie
über den Proxy (der blockt `/api/health/*`).

## Health-Endpunkte

| Pfad                | Antwort                                                                                                                                                                                                     |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/api/health/live`  | 200 `{"status":"ok"}`, ohne Datenbank. Container-Healthcheck: `node scripts/healthcheck.mjs`.                                                                                                               |
| `/api/health/ready` | `healthReadySchema`; 200 nur bei erreichbarer DB und kompatiblem Schema (`schemaVersion ≥ expectedSchemaVersion` und App ≥ `minAppVersion`), sonst 503. Der Wartungsmodus bleibt 200 (`maintenance: true`). |

## Lokaler Test

`docker stack deploy` darf nur auf einem eigenen Swarm laufen (nie auf einem Entwicklungsrechner mit fremden
Containern). Isoliert in Docker-in-Docker:

```bash
docker run -d --privileged --name ipam-dind -e DOCKER_TLS_CERTDIR= -p 127.0.0.1:3111:80 -p 127.0.0.1:3211:443 docker:dind
# Images laden: docker save ipam-app:dev ipam-updater:dev caddy:2-alpine mariadb:11.8 | docker exec -i ipam-dind docker load
# dann im Container: swarm init, Node-Label ipam.db=true, Secrets anlegen, stack deploy mit TLS_MODE=internal
```
