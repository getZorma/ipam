# Installation und Betrieb mit `setup.sh`

`setup.sh` installiert, aktualisiert und wartet Zorma IPAM auf einem Docker-Swarm (Single-Node
ist der Standard). Es ist ein dünner Auslöser für `ipamctl` aus dem Updater-Image – dieselbe
Logik wie der Web-Updater – und funktioniert auch, wenn App oder Updater-Dienst defekt sind.
Technische Details zum Stack: [betrieb/stack.md](betrieb/stack.md) · Verträge:
[contracts/ipamctl.md](contracts/ipamctl.md).

Dieses Dokument ist die Referenz zu `setup.sh`. Die Abläufe im Betrieb – Update per Web und Shell,
Backup und Restore, Rollback, Entra ID, SMTP, Audit-Aufbewahrung, Fehlersuche – beschreibt das
[Betriebshandbuch](BETRIEB.md).

## Voraussetzungen

| Voraussetzung  | Wert                                                                                 |
| -------------- | ------------------------------------------------------------------------------------ |
| Betriebssystem | Debian, Ubuntu oder RHEL-Familie (Rocky, Alma, CentOS, Fedora), `amd64` oder `arm64` |
| Ressourcen     | ≥ 2 GB RAM, ≥ 10 GB frei unter `IPAM_HOME` (Standard `/opt/zorma-ipam`)              |
| Rechte         | root (`sudo`)                                                                        |
| Netz           | Ports **80** und **443** frei; Domain zeigt auf den Server (für Let's Encrypt)       |
| Software       | Docker Engine ≥ 24 (wird auf Wunsch installiert), `curl`, `jq`, `openssl`            |
| Internetzugang | Zugriff auf `ghcr.io` (Images) und `github.com` (Release-Manifeste)                  |

## Installation

```bash
curl -fsSLO https://github.com/getZorma/ipam/releases/latest/download/setup.sh
chmod +x setup.sh
sudo ./setup.sh install
```

`setup.sh install` fragt nach: **Domain**, **TLS-Modus**, **Update-Kanal**, optional **SMTP**,
optional **Microsoft Entra ID**, **Backup-Zeitplan** und dem **ersten Administrator**. Danach
prüft es Docker und Swarm (aktiviert ihn bei Bedarf), erzeugt die Secrets, lädt das
Release-Manifest, **prüft dessen Ed25519-Signatur** und startet `ipamctl install`. Zum Schluss legt
es den ersten Administrator als **lokales Konto** an und zeigt einen **Einmal-Link** (7 Tage gültig)
zum Setzen des Passworts an – kein Passwort in der Shell.

### TLS-Modi

| Modus      | Wann                                                                                           |
| ---------- | ---------------------------------------------------------------------------------------------- |
| `acme`     | Server aus dem Internet erreichbar: Let's Encrypt, automatisch (E-Mail-Adresse nötig)          |
| `custom`   | eigenes Zertifikat: `IPAM_TLS_CERT_FILE`, `IPAM_TLS_KEY_FILE` (PEM)                            |
| `internal` | selbstsigniertes Zertifikat der internen CA (Test, isolierte Netze)                            |
| `off`      | hinter einem vorgelagerten Proxy/Load Balancer, der TLS beendet; `BASE_URL` bleibt `https://…` |

### Entra ID (optional)

Lokale Konten funktionieren immer. Die Entra-Abfrage lässt sich überspringen; Entra kann auch später
unter **Administration → Anmeldung** eingerichtet und jederzeit abgeschaltet werden (nur der eigene
Tenant). Wer es gleich einrichten will, trägt in Entra eine App-Registrierung mit der Redirect-URI
`https://<domain>/api/auth/entra/callback` ein und gibt Tenant-ID, Client-ID und Client-Secret an.

### SMTP (optional)

Ohne SMTP zeigt die App Einladungs- und Reset-Links dem Einladenden einmalig an. Mit SMTP:
`SMTP_SECURITY` = `none` (unverschlüsselt, Port 25), `starttls` (Port 587, Standard) oder `tls`
(implizites TLS, Port 465).

### Nicht-interaktiv

```bash
sudo IPAM_ADMIN_PASSWORD_FILE=/root/admin.pw ./setup.sh install --non-interactive --config ipam.conf
```

`ipam.conf` enthält `IPAM_*=Wert`-Zeilen (Kommentare mit `#`); Umgebungsvariablen haben Vorrang vor
der Datei. **Secrets werden nie als Wert, sondern als Datei übergeben (`*_FILE`).**

```ini
IPAM_DOMAIN=ipam.example.com
IPAM_TLS_MODE=acme
IPAM_ACME_EMAIL=ops@example.com
IPAM_CHANNEL=stable
IPAM_ADMIN_EMAIL=admin@example.com
IPAM_ADMIN_NAME=Erika Admin

# optional: Mail
IPAM_SMTP_HOST=smtp.example.com
IPAM_SMTP_SECURITY=starttls
IPAM_SMTP_PORT=587
IPAM_SMTP_USER=ipam@example.com
IPAM_SMTP_PASSWORD_FILE=/root/smtp.pw
IPAM_SMTP_FROM=Zorma IPAM <ipam@example.com>

# optional: Entra ID (alle drei Angaben nötig)
#IPAM_ENTRA_TENANT_ID=…
#IPAM_ENTRA_CLIENT_ID=…
#IPAM_ENTRA_CLIENT_SECRET_FILE=/root/entra.secret

# Backups
IPAM_BACKUP_CRON=0 2 * * *
IPAM_BACKUP_RETENTION_DAILY=14
IPAM_BACKUP_RETENTION_WEEKLY=8
```

Weitere Schlüssel: `IPAM_BASE_URL`, `IPAM_TLS_CERT_FILE`, `IPAM_TLS_KEY_FILE`, `IPAM_ADMIN_PASSWORD_FILE`
(statt Einmal-Link), `IPAM_BACKUP_AGE_RECIPIENTS`, `IPAM_SWARM_ADVERTISE_ADDR`,
`IPAM_INSTALL_DOCKER=true` und `IPAM_INSTALL_PACKAGES=true` (fehlende Software ohne Rückfrage
installieren), `IPAM_EXPORT_PASSPHRASE_FILE`. `setup.sh --help` listet alle Optionen.

`--dry-run` führt nur Prüfungen aus und gibt den Plan aus; `install` ist **idempotent**
(auf einer bestehenden Installation wechselt es in `config` bzw. `update`; eine unterbrochene
Installation lässt sich einfach erneut starten, vorhandene Secrets bleiben).

## Befehle

| Befehl                                    | Wirkung                                                                                  |
| ----------------------------------------- | ---------------------------------------------------------------------------------------- |
| `install`                                 | Erstinstallation                                                                         |
| `update [--version X] [--channel K]`      | Kanal-Index laden, Version wählen, Änderungen anzeigen, `ipamctl update` (Journal live)  |
| `status`                                  | Version, Vorversion, Dienste, Health, letztes Backup                                     |
| `backup`                                  | sofort ein Backup erstellen (`backups/`)                                                 |
| `restore <datei>`                         | Datenbank aus einem Backup wiederherstellen (**ersetzt den aktuellen Stand**)            |
| `rollback`                                | zurück auf die Vorversion                                                                |
| `config [show \| set K=V…]`               | Konfiguration ändern (Kanal, TLS, SMTP, Backup …) und den Stack neu bereitstellen        |
| `reset-admin --email <mail>`              | neuen Einmal-Link für ein lokales Administrator-Konto (Notfallzugang)                    |
| `export-keys [--output <datei>]`          | Verschlüsselungsschlüssel passphrase-verschlüsselt exportieren                           |
| `uninstall [--purge-data] [--purge-home]` | Stack und Secrets entfernen; Datenbank/`IPAM_HOME` nur auf ausdrücklichen Wunsch löschen |

**Exit-Codes** wie bei `ipamctl`: `0` ok · `1` Fehler · `2` Aufruf/Konfiguration · `3` Preflight ·
`4` Manifest abgelehnt · `5` ein anderer Job läuft · `6` fehlgeschlagen, automatisch zurückgerollt ·
`7` fehlgeschlagen **und** Rollback fehlgeschlagen (manuelles Eingreifen, Journal unter
`state/jobs/`) · `8` nichts zu tun. Zerstörerische Befehle (`restore`, `rollback`, `uninstall`)
verlangen im nicht-interaktiven Betrieb `--yes`.

### Updates

`update` lädt `channels/<kanal>.json`, zeigt Changelog und Kennzeichen (_Sicherheitsupdate_,
_nicht ohne Restore rückrollbar_) und startet `ipamctl update` mit dem Updater-Image der Zielversion.
Ist ein Zwischenschritt nötig (`minUpgradeFrom`), nennt `setup.sh` den Pfad und installiert zuerst
die nächste Zwischenversion. Vor jedem Update läuft ein Backup; schlägt etwas fehl, stellt `ipamctl`
den vorherigen Stand wieder her. Die App ist während des Updates kurz schreibgeschützt.

### Backups und Restore

Geplante Backups schreibt der Dienst `backup` nach `BACKUP_CRON` (UTC) in `<IPAM_HOME>/backups/`
(`*.sql.zst` + `*.meta.json`, optional mit `age` verschlüsselt). Restore:
`sudo ./setup.sh restore backups/<datei>.sql.zst`.

### Schlüssel sichern

`sudo ./setup.sh export-keys` schreibt `app_encryption_key` und `app_secret_key` mit einer
Passphrase verschlüsselt in eine Datei. Ohne `app_encryption_key` sind TOTP-, VPN- und
Entra-Secrets nach einem Totalverlust **nicht wiederherstellbar** (Datenbank-Dumps enthalten nur
Ciphertext). Datei und Passphrase getrennt von den Backups aufbewahren. Entschlüsseln:

```bash
openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -md sha256 -in ipam-keys-….enc
```

## Verzeichnisse und Konfiguration

```
/opt/zorma-ipam/               (IPAM_HOME, --ipam-home)
  setup.sh                     Kopie des ausgeführten Skripts
  config/ipam.env              Konfiguration, 0600 (SCHLÜSSEL=Wert, ohne Anführungszeichen)
  config/secrets/              Secrets, Verzeichnis 0700, Dateien 0600 – Quelle der Docker Secrets
  state/                       current.json, previous.json, releases/, jobs/, incoming/ (temporär)
  backups/                     Dumps und Metadaten
```

Die Docker Secrets heißen `ipam_<name>_<version>` (Standard `v1`); eine Änderung eines Secrets
(`setup.sh config`) legt alle Secrets unter der nächsten Version an, stellt den Stack um und
entfernt die alten.

## Sicherheit

- **Signaturprüfung:** `setup.sh` prüft die Ed25519-Signatur von `release.json` gegen die im Skript
  eingebetteten öffentlichen Schlüssel (OpenSSL ≥ 3; sonst läuft die Prüfung in einem gepinnten
  Container) und verlangt Images per `@sha256:`-Digest aus der Allowlist
  (`ghcr.io/getzorma/ipam-*`, offizielle `caddy` und `mariadb`). Danach prüft `ipamctl` erneut.
  Das Skript stammt aus demselben Release und sollte nur über HTTPS aus dem Projekt bezogen werden.
- Secrets liegen nur in `config/secrets/` (0600) und als Docker Secrets – nie in `ipam.env`, in der
  Prozessliste oder in Logs. Der Einmal-Link wird nur im Terminal angezeigt.
- Die App läuft ohne Docker-Socket; nur der Updater und die Update-Jobs sprechen mit Docker.
- `setup.sh` fasst nichts außerhalb von `IPAM_HOME` und dem Stack `ipam` an; `uninstall` löscht nur Secrets
  mit den Namen dieses Projekts und verlässt den Swarm nicht.
- Für Test-Releases mit eigenem Schlüssel: `IPAM_TRUSTED_KEYS_FILE` (Zeilen `id:base64`) – nicht
  für Produktion.

## Fehlersuche

| Beobachtung                       | Maßnahme                                                                                |
| --------------------------------- | --------------------------------------------------------------------------------------- |
| Exit 3 „Port 80 ist belegt“       | anderen Webserver stoppen oder `TLS_MODE=off` hinter einem Proxy betreiben              |
| Exit 4                            | Signatur/Registry/Version abgelehnt – nichts wurde verändert; Skript und Release prüfen |
| Exit 5                            | läuft schon ein Job: `setup.sh status`, Journal unter `state/jobs/`                     |
| Exit 6 / 7                        | `state/jobs/<job>.jsonl` lesen; bei 7 `setup.sh restore` mit dem Pre-Update-Backup      |
| Admin ausgesperrt                 | `setup.sh reset-admin --email …` erzeugt einen neuen Einmal-Link                        |
| Zertifikat wird nicht ausgestellt | DNS und Ports 80/443 prüfen, `docker service logs ipam_proxy`                           |

## Entwickeln und testen

```bash
shellcheck -x setup.sh              # Lint
pnpm exec bats tests/setup-sh       # Tests (docker/curl als Attrappen, kein Root nötig)
deploy/validate.sh                  # stack config, Caddyfile je TLS-Modus, shellcheck
bash deploy/e2e/dind.sh             # echter Durchlauf in docker:dind (siehe unten)
```

`deploy/e2e/dind.sh` baut App- und Updater-Image (Testschlüssel per `IPAM_TRUSTED_KEYS_JSON`), startet
`docker:dind` (`ipam-b5-dind`) mit lokaler Registry unter `ghcr.io`, signiert zwei Releases und ruft dann
`setup.sh install` → Login-Seite → `status` → `update` → `rollback` → `backup` → `restore` → `reset-admin` →
`config` → `uninstall` auf. Auf dem Host wird nichts deployt; Container und `ipam-b5-e2e/*`-Images werden am
Ende entfernt (`KEEP=1` behält den dind-Container).

Die Release-Pipeline trägt die öffentlichen Schlüssel aus `updater/keys/trusted-keys.json` mit
`deploy/embed-keys.sh` in `setup.sh` ein (Block `EMBEDDED_KEYS`); `IPAM_TRUSTED_KEYS_FILE` akzeptiert auch
diese JSON-Datei. Der Proxy-Port lässt sich über `IPAM_HTTP_PORT`/`IPAM_HTTPS_PORT` in `config/ipam.env`
verschieben (nur für Tests und Sonderfälle).

Die bats-Tests prüfen Ablauf, Idempotenz, Signaturprüfung (mit einem frisch erzeugten Schlüssel),
Entra-/SMTP-Pfade, `--dry-run`, Exit-Codes und alle Befehle.
