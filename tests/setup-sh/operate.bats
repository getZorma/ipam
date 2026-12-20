#!/usr/bin/env bats
# update, status, backup, rollback, restore, config, reset-admin, export-keys, uninstall.

load helpers

setup_file() { make_release_fixtures "$BATS_FILE_TMPDIR/fixtures"; }
setup() {
  setup_sandbox
  export IPAM_MANIFEST_BASE_URL=https://example.test
  install_fixture_state 1.1.0
}

ipamctl_lines() { grep -E '^run ' "$STUB_STATE/docker.log" || true; }

# --- update ----------------------------------------------------------------------------------

@test "update: aktualisiert auf die neueste erreichbare Version über ipamctl update" {
  run "$SETUP_SH" update --non-interactive --version 1.2.0
  [ "$status" -eq 0 ]
  [[ $output == *"Version 1.2.0"*"Änderungen"* ]] || [[ $output == *"Änderungen"* ]]
  [[ $output == *"Version 1.2.0: Änderungen"* ]]
  line=$(ipamctl_lines | grep ' update ')
  [[ $line == *"ghcr.io/getzorma/ipam-updater@sha256:bbbb"* ]]
  [[ $line == *"--manifest $IPAM_HOME/state/incoming/"* ]]
  [[ $line == *"--signature "* ]]
  [ "$(jq -r .version "$IPAM_HOME/state/current.json")" = "1.2.0" ]
  [ ! -d "$IPAM_HOME/state/incoming" ]
}

@test "update ohne Version: wählt die neueste Version, die direkt erreichbar ist, und nennt Zwischenschritte" {
  # 1.1.0 → 1.3.0 verlangt 1.2.0 als Zwischenversion (minUpgradeFrom 1.2.0)
  run "$SETUP_SH" update --non-interactive
  [ "$status" -eq 0 ]
  [[ $output == *"Zwischen"* || $output == *"nacheinander"* ]]
  [ "$(jq -r .version "$IPAM_HOME/state/current.json")" = "1.2.0" ]
}

@test "update: bereits aktuell ⇒ Exit 8 (nichts zu tun)" {
  install_fixture_state 1.3.0
  run "$SETUP_SH" update --non-interactive
  [ "$status" -eq 8 ]
  ! ipamctl_lines | grep -q ' update '
}

@test "update: Downgrade wird abgelehnt (Exit 2)" {
  install_fixture_state 1.3.0
  run "$SETUP_SH" update --non-interactive --version 1.1.0
  [ "$status" -eq 2 ]
  [[ $output == *"Downgrade"* ]]
}

@test "update: Exit-Codes von ipamctl werden unverändert durchgereicht" {
  for rc in 3 4 5 6 7; do
    install_fixture_state 1.1.0
    STUB_IPAMCTL_RC=$rc run "$SETUP_SH" update --non-interactive --version 1.2.0
    [ "$status" -eq "$rc" ]
    # nach einem Fehler bleibt der Zustand unverändert
    [ "$(jq -r .version "$IPAM_HOME/state/current.json")" = "1.1.0" ]
  done
}

@test "update: Rollback-Meldung bei Exit 6, manueller Eingriff bei Exit 7" {
  STUB_IPAMCTL_RC=6 run "$SETUP_SH" update --non-interactive --version 1.2.0
  [[ $output == *"Rollback war erfolgreich"* ]]
  STUB_IPAMCTL_RC=7 run "$SETUP_SH" update --non-interactive --version 1.2.0
  [[ $output == *"Manuelles Eingreifen"* ]]
}

@test "update: manipuliertes Manifest ⇒ Exit 4 ohne ipamctl" {
  cp -r "$FIXTURES" "$BATS_TEST_TMPDIR/fx"
  printf ' ' >>"$BATS_TEST_TMPDIR/fx/1.2.0/release.json"
  FIXTURES="$BATS_TEST_TMPDIR/fx" run "$SETUP_SH" update --non-interactive --version 1.2.0
  [ "$status" -eq 4 ]
  [ -z "$(ipamctl_lines)" ]
}

@test "update: Kanal beta ist für stable-Manifest unkritisch, stable-Installation lehnt Beta-Manifest ab" {
  mkdir -p "$BATS_TEST_TMPDIR/beta"
  jq '.version = "1.2.0-beta.1" | .channel = "beta"' "$FIXTURES/1.2.0/release.json" >"$BATS_TEST_TMPDIR/beta/release.json"
  sign_manifest "$FIXTURES/key.pem" "$BATS_TEST_TMPDIR/beta/release.json" "$BATS_TEST_TMPDIR/beta/release.json.sig"
  run "$SETUP_SH" update --non-interactive --manifest "$BATS_TEST_TMPDIR/beta/release.json" --signature "$BATS_TEST_TMPDIR/beta/release.json.sig"
  [ "$status" -eq 4 ]
}

@test "update: Direktupdate über minUpgradeFrom hinaus wird für lokale Manifeste abgelehnt" {
  run "$SETUP_SH" update --non-interactive --manifest "$FIXTURES/1.3.0/release.json" --signature "$FIXTURES/1.3.0/release.json.sig"
  [ "$status" -eq 4 ]
  [[ $output == *"Zwischenversion"* ]]
}

@test "update --channel: wechselt den Kanal in ipam.env" {
  run "$SETUP_SH" update --non-interactive --channel stable --version 1.2.0
  [ "$status" -eq 0 ]
  grep -qx 'UPDATE_CHANNEL=stable' "$IPAM_HOME/config/ipam.env"
}

@test "update --dry-run: gibt --dry-run an ipamctl weiter und verändert den Zustand nicht" {
  run "$SETUP_SH" update --non-interactive --dry-run --version 1.2.0
  [ "$status" -eq 0 ]
  ipamctl_lines | grep ' update ' | grep -q -- '--dry-run'
  [ "$(jq -r .version "$IPAM_HOME/state/current.json")" = "1.1.0" ]
}

# --- status, backup, rollback, restore -------------------------------------------------------

@test "status: zeigt Version, Dienste, Gesundheit und ruft ipamctl status auf" {
  printf '{"file":"x.sql.zst","kind":"manual","createdAt":"2026-12-18T02:00:00.000Z"}' >"$IPAM_HOME/backups/x.meta.json"
  run "$SETUP_SH" status
  [ "$status" -eq 0 ]
  [[ $output == *"1.1.0"* ]]
  [[ $output == *"ipam_app"* ]]
  [[ $output == *"Schema 2/2"* ]]
  [[ $output == *"x.sql.zst"* ]]
  [[ $output == *"ipamctl-status-stub"* ]]
}

@test "backup: ipamctl backup --kind manual mit dem installierten Updater-Image" {
  run "$SETUP_SH" backup
  [ "$status" -eq 0 ]
  line=$(ipamctl_lines)
  [[ $line == *"ghcr.io/getzorma/ipam-updater@sha256:bbbb"* ]]
  [[ $line == *" backup --kind manual"* ]]
}

@test "backup: Exit-Code wird durchgereicht" {
  STUB_IPAMCTL_RC=5 run "$SETUP_SH" backup
  [ "$status" -eq 5 ]
}

@test "rollback: nicht-interaktiv nur mit --yes" {
  run "$SETUP_SH" rollback --non-interactive
  [ "$status" -eq 2 ]
  [ -z "$(ipamctl_lines)" ]
  run "$SETUP_SH" rollback --non-interactive --yes
  [ "$status" -eq 0 ]
  ipamctl_lines | grep -q ' rollback '
}

@test "restore: verlangt eine Datei und --yes" {
  run "$SETUP_SH" restore
  [ "$status" -eq 2 ]
  run "$SETUP_SH" restore "$IPAM_HOME/backups/fehlt.sql.zst"
  [ "$status" -eq 2 ]
  : >"$IPAM_HOME/backups/b.sql.zst"
  run "$SETUP_SH" restore --non-interactive "$IPAM_HOME/backups/b.sql.zst"
  [ "$status" -eq 2 ]
  run "$SETUP_SH" restore --non-interactive --yes "$IPAM_HOME/backups/b.sql.zst"
  [ "$status" -eq 0 ]
  ipamctl_lines | grep -q " restore $IPAM_HOME/backups/b.sql.zst"
}

@test "restore: Dateien außerhalb von backups/ werden dorthin kopiert" {
  : >"$BATS_TEST_TMPDIR/extern.sql.zst"
  printf '{}' >"$BATS_TEST_TMPDIR/extern.meta.json"
  run "$SETUP_SH" restore --non-interactive --yes "$BATS_TEST_TMPDIR/extern.sql.zst"
  [ "$status" -eq 0 ]
  [ -f "$IPAM_HOME/backups/extern.sql.zst" ]
  [ -f "$IPAM_HOME/backups/extern.meta.json" ]
  ipamctl_lines | grep -q " restore $IPAM_HOME/backups/extern.sql.zst"
}

# --- config ----------------------------------------------------------------------------------

@test "config set: ändert ipam.env und stellt den Stack mit dem installierten Release neu bereit" {
  run "$SETUP_SH" config set 'BACKUP_CRON=30 3 * * *' BACKUP_RETENTION_DAILY=7
  [ "$status" -eq 0 ]
  grep -qx 'BACKUP_CRON=30 3 \* \* \*' "$IPAM_HOME/config/ipam.env"
  grep -qx 'BACKUP_RETENTION_DAILY=7' "$IPAM_HOME/config/ipam.env"
  [ "$(stat -c %a "$IPAM_HOME/config/ipam.env")" = "600" ]
  grep -q '^stack deploy' "$STUB_STATE/docker.log"
  grep -qx 'IPAM_VERSION=1.1.0' "$STUB_STATE/stack-env.txt"
  grep -qx 'IPAM_IMAGE_APP=ghcr.io/getzorma/ipam-app@sha256:aaaa'"$(printf 'a%.0s' {1..60})" "$STUB_STATE/stack-env.txt"
  grep -Fqx 'BACKUP_CRON=30 3 * * *' "$STUB_STATE/stack-env.txt"
}

@test "config set: ungültige Werte und nicht erlaubte Schlüssel werden abgelehnt" {
  run "$SETUP_SH" config set SMTP_SECURITY=ssl
  [ "$status" -eq 2 ]
  run "$SETUP_SH" config set TLS_MODE=foo
  [ "$status" -eq 2 ]
  run "$SETUP_SH" config set DB_USER=root
  [ "$status" -eq 2 ]
  run "$SETUP_SH" config set BASE_URL=http://ipam.test
  [ "$status" -eq 2 ]
  ! grep -q '^stack deploy' "$STUB_STATE/docker.log"
}

@test "config set SMTP_SECURITY=tls wird übernommen" {
  run "$SETUP_SH" config set SMTP_SECURITY=tls SMTP_HOST=smtp.example.test SMTP_PORT=465
  [ "$status" -eq 0 ]
  grep -qx 'SMTP_SECURITY=tls' "$IPAM_HOME/config/ipam.env"
}

@test "config --dry-run: zeigt die Änderung, schreibt und deployt nichts" {
  before=$(sha256sum "$IPAM_HOME/config/ipam.env")
  run "$SETUP_SH" config set BACKUP_CRON='0 4 * * *' --dry-run
  [ "$status" -eq 0 ]
  [[ $output == *"BACKUP_CRON"* ]]
  [ "$before" = "$(sha256sum "$IPAM_HOME/config/ipam.env")" ]
  ! grep -q '^stack deploy' "$STUB_STATE/docker.log"
}

@test "config show: listet die Konfiguration" {
  run "$SETUP_SH" config show
  [ "$status" -eq 0 ]
  [[ $output == *"BASE_URL=https://ipam.test"* ]]
}

@test "config: geändertes SMTP-Passwort rotiert die Docker Secrets auf v2 und räumt v1 auf" {
  # Zustand der Docker Secrets wie nach der Installation
  for n in db_root_password db_app_password db_migrate_password app_secret_key app_encryption_key updater_token smtp_password entra_client_secret tls_cert tls_key; do
    printf '%s' "$(sha256sum "$IPAM_HOME/config/secrets/$n" | cut -d' ' -f1)" >"$STUB_STATE/secrets/ipam_${n}_v1" 2>/dev/null || { mkdir -p "$STUB_STATE/secrets"; printf '%s' "$(sha256sum "$IPAM_HOME/config/secrets/$n" | cut -d' ' -f1)" >"$STUB_STATE/secrets/ipam_${n}_v1"; }
  done
  printf 'neues-smtp-passwort' >"$BATS_TEST_TMPDIR/smtp.pw"
  IPAM_SMTP_HOST=smtp.example.test IPAM_SMTP_SECURITY=starttls IPAM_SMTP_USER=mailer \
    IPAM_SMTP_PASSWORD_FILE="$BATS_TEST_TMPDIR/smtp.pw" IPAM_DOMAIN=ipam.test IPAM_TLS_MODE=internal \
    run "$SETUP_SH" config --non-interactive
  [ "$status" -eq 0 ]
  [ "$(cat "$IPAM_HOME/config/secrets/smtp_password")" = "neues-smtp-passwort" ]
  grep -qx 'IPAM_SECRETS_VERSION=v2' "$IPAM_HOME/config/ipam.env"
  grep -qx 'IPAM_SECRET_DB_MIGRATE=ipam_db_migrate_password_v2' "$IPAM_HOME/config/ipam.env"
  [ -f "$STUB_STATE/secrets/ipam_smtp_password_v2" ]
  [ -f "$STUB_STATE/secrets/ipam_db_app_password_v2" ]
  [ ! -f "$STUB_STATE/secrets/ipam_smtp_password_v1" ]
  grep -qx 'IPAM_SECRETS_VERSION=v2' "$STUB_STATE/stack-env.txt"
}

# --- reset-admin, export-keys, uninstall -----------------------------------------------------

@test "reset-admin: erzeugt einen Einmal-Link für ein lokales Konto" {
  run "$SETUP_SH" reset-admin --non-interactive --email admin@example.test
  [ "$status" -eq 0 ]
  [[ $output == *"https://ipam.test/invite/TOKEN123"* ]]
  grep -q 'create-admin.mjs --email admin@example.test --name Administrator --json' "$STUB_STATE/docker.log"
}

@test "reset-admin: ohne E-Mail nicht-interaktiv ⇒ Exit 2" {
  run "$SETUP_SH" reset-admin --non-interactive
  [ "$status" -eq 2 ]
}

@test "reset-admin: Fehler des Skripts ⇒ Exit 1 und kein Link in der Ausgabe" {
  STUB_ADMIN_OUTPUT='{"ok":false}' run "$SETUP_SH" reset-admin --non-interactive --email admin@example.test
  [ "$status" -eq 1 ]
}

@test "export-keys: verschlüsselt die Schlüssel mit einer Passphrase" {
  printf 'meine-passphrase' >"$BATS_TEST_TMPDIR/pass"
  IPAM_EXPORT_PASSPHRASE_FILE="$BATS_TEST_TMPDIR/pass" run "$SETUP_SH" export-keys --non-interactive --output "$BATS_TEST_TMPDIR/keys.enc"
  [ "$status" -eq 0 ]
  [ "$(stat -c %a "$BATS_TEST_TMPDIR/keys.enc")" = "600" ]
  ! grep -q 'secret-app_encryption_key' "$BATS_TEST_TMPDIR/keys.enc"
  run openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -md sha256 -in "$BATS_TEST_TMPDIR/keys.enc" -pass "file:$BATS_TEST_TMPDIR/pass"
  [ "$status" -eq 0 ]
  [[ $output == *"app_encryption_key=secret-app_encryption_key"* ]]
  [[ $output == *"app_secret_key=secret-app_secret_key"* ]]
  [[ $output != *"db_root_password"* ]]
}

@test "export-keys: falsche Passphrase entschlüsselt nicht, vorhandene Datei wird nicht überschrieben" {
  printf 'richtig' >"$BATS_TEST_TMPDIR/pass"
  printf 'falsch' >"$BATS_TEST_TMPDIR/wrong"
  IPAM_EXPORT_PASSPHRASE_FILE="$BATS_TEST_TMPDIR/pass" run "$SETUP_SH" export-keys --non-interactive --output "$BATS_TEST_TMPDIR/k.enc"
  [ "$status" -eq 0 ]
  run openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -md sha256 -in "$BATS_TEST_TMPDIR/k.enc" -pass "file:$BATS_TEST_TMPDIR/wrong"
  [ "$status" -ne 0 ]
  IPAM_EXPORT_PASSPHRASE_FILE="$BATS_TEST_TMPDIR/pass" run "$SETUP_SH" export-keys --non-interactive --output "$BATS_TEST_TMPDIR/k.enc"
  [ "$status" -eq 2 ]
}

@test "export-keys: ohne Passphrase nicht-interaktiv ⇒ Exit 2" {
  run "$SETUP_SH" export-keys --non-interactive --output "$BATS_TEST_TMPDIR/k.enc"
  [ "$status" -eq 2 ]
  [ ! -e "$BATS_TEST_TMPDIR/k.enc" ]
}

@test "uninstall: verlangt --yes, entfernt Stack und Secrets, lässt Volumes und IPAM_HOME stehen" {
  mkdir -p "$STUB_STATE/secrets"
  : >"$STUB_STATE/secrets/ipam_db_root_password_v1"
  : >"$STUB_STATE/secrets/fremdes_secret"
  export STUB_PS=""
  run "$SETUP_SH" uninstall --non-interactive
  [ "$status" -eq 2 ]
  run "$SETUP_SH" uninstall --non-interactive --yes
  [ "$status" -eq 0 ]
  grep -q '^stack rm ipam' "$STUB_STATE/docker.log"
  [ ! -f "$STUB_STATE/secrets/ipam_db_root_password_v1" ]
  [ -f "$STUB_STATE/secrets/fremdes_secret" ]
  ! grep -q '^volume rm' "$STUB_STATE/docker.log"
  [ -d "$IPAM_HOME/config" ]
}

@test "uninstall --purge-data --purge-home: löscht Volumes und IPAM_HOME" {
  export STUB_PS=""
  run "$SETUP_SH" uninstall --non-interactive --yes --purge-data --purge-home
  [ "$status" -eq 0 ]
  grep -q '^volume rm ipam_db_data' "$STUB_STATE/docker.log"
  [ ! -e "$IPAM_HOME" ]
}

@test "uninstall --dry-run verändert nichts" {
  run "$SETUP_SH" uninstall --non-interactive --yes --purge-data --purge-home --dry-run
  [ "$status" -eq 0 ]
  [ -d "$IPAM_HOME" ]
  ! grep -qE '^(stack rm|volume rm|secret rm)' "$STUB_STATE/docker.log"
}

@test "config: stack deploy bekommt IPAM_BUNDLE_DIR (Configs aus dem Bundle) und die Migrations-Secret-Variable" {
  run "$SETUP_SH" config set LOG_LEVEL=debug
  [ "$status" -eq 0 ]
  grep -q '^IPAM_BUNDLE_DIR=.*/state/releases/1.1.0/bundle$' "$STUB_STATE/stack-env.txt"
  grep -qx 'IPAM_SECRET_DB_MIGRATE=ipam_db_migrate_password_v1' "$IPAM_HOME/config/ipam.env"
  [ -f "$IPAM_HOME/state/releases/1.1.0/bundle/stack.yml" ]
}

@test "config: veraltete Schlüssel *_PASSWORD_FILE werden aus ipam.env entfernt" {
  printf 'DB_MIGRATE_PASSWORD_FILE=/x\nUPDATER_TOKEN_FILE=/y\n' >>"$IPAM_HOME/config/ipam.env"
  run "$SETUP_SH" config set LOG_LEVEL=debug
  [ "$status" -eq 0 ]
  ! grep -q 'PASSWORD_FILE\|UPDATER_TOKEN_FILE' "$IPAM_HOME/config/ipam.env"
}

@test "restore --identity: age-Schlüssel wird gemountet und an ipamctl weitergegeben" {
  : >"$IPAM_HOME/backups/b.sql.zst.age"
  printf 'AGE-SECRET-KEY-X' >"$BATS_TEST_TMPDIR/age.key"
  run "$SETUP_SH" restore --non-interactive --yes --identity "$BATS_TEST_TMPDIR/age.key" "$IPAM_HOME/backups/b.sql.zst.age"
  [ "$status" -eq 0 ]
  line=$(ipamctl_lines | grep ' restore ')
  [[ $line == *"-v $BATS_TEST_TMPDIR/age.key:$BATS_TEST_TMPDIR/age.key:ro"* ]]
  [[ $line == *"--identity $BATS_TEST_TMPDIR/age.key"* ]]
}

@test "Upgrade-Test-Gerüst: backup/restore/rollback/update laufen mit --non-interactive --yes" {
  run "$SETUP_SH" update --non-interactive --yes --version 1.2.0
  [ "$status" -eq 0 ]
  run "$SETUP_SH" rollback --non-interactive --yes
  [ "$status" -eq 0 ]
  run "$SETUP_SH" backup --non-interactive
  [ "$status" -eq 0 ]
  : >"$IPAM_HOME/backups/x.sql.zst"
  run "$SETUP_SH" restore "$IPAM_HOME/backups/x.sql.zst" --non-interactive --yes
  [ "$status" -eq 0 ]
}

@test "uninstall: entfernt übrig gebliebene Job-Dienste von ipamctl und setup.sh, nicht aber fremde Dienste" {
  export STUB_PS="" STUB_SERVICES="ipam-job-upd-20261219T101500Z-ab12cd ipam-setup-admin-1a2b3c fremder-dienst"
  run "$SETUP_SH" uninstall --non-interactive --yes
  [ "$status" -eq 0 ]
  grep -qx 'ipam-job-upd-20261219T101500Z-ab12cd' "$STUB_STATE/service-rm.log"
  grep -qx 'ipam-setup-admin-1a2b3c' "$STUB_STATE/service-rm.log"
  ! grep -q 'fremder-dienst' "$STUB_STATE/service-rm.log"
}
