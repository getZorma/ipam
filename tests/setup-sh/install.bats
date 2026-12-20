#!/usr/bin/env bats
# setup.sh install: Ablauf, Idempotenz, Entra optional, SMTP, Signaturprüfung, --dry-run.

load helpers

setup_file() { make_release_fixtures "$BATS_FILE_TMPDIR/fixtures"; }
setup() {
  setup_sandbox
  base_install_env
  export IPAM_MANIFEST_BASE_URL=https://example.test
}

install_cmd() { "$SETUP_SH" install --non-interactive "$@"; }

@test "install: legt Swarm, Secrets, Konfiguration an und startet ipamctl install mit dem Updater der Zielversion" {
  run install_cmd
  [ "$status" -eq 0 ]
  [[ $output == *"Signatur gültig"* ]]

  # Swarm initialisiert und Node-Label gesetzt
  grep -q '^swarm init' "$STUB_STATE/docker.log"
  grep -q 'node update --label-add ipam.db=true' "$STUB_STATE/docker.log"

  # Secrets: Dateien 0600, Docker Secrets mit Version v1
  for n in db_root_password db_app_password db_migrate_password app_secret_key app_encryption_key updater_token smtp_password entra_client_secret tls_cert tls_key; do
    [ -f "$IPAM_HOME/config/secrets/$n" ]
    [ "$(stat -c %a "$IPAM_HOME/config/secrets/$n")" = "600" ]
    [ -f "$STUB_STATE/secrets/ipam_${n}_v1" ]
  done
  [ "$(stat -c %a "$IPAM_HOME/config/secrets")" = "700" ]
  [ "$(wc -c <"$IPAM_HOME/config/secrets/db_app_password")" -ge 32 ]
  [ "$(wc -c <"$IPAM_HOME/config/secrets/app_encryption_key")" -ge 32 ]

  # ipam.env
  [ "$(stat -c %a "$IPAM_HOME/config/ipam.env")" = "600" ]
  grep -qx 'IPAM_DOMAIN=ipam.test' "$IPAM_HOME/config/ipam.env"
  grep -qx 'BASE_URL=https://ipam.test' "$IPAM_HOME/config/ipam.env"
  grep -qx 'TLS_MODE=internal' "$IPAM_HOME/config/ipam.env"
  grep -qx 'UPDATE_CHANNEL=stable' "$IPAM_HOME/config/ipam.env"
  ! grep -qi 'password=' "$IPAM_HOME/config/ipam.env"
  # Vertrag mit ipamctl (updater/README.md): Swarm-Secret für Jobs, keine Secret-Dateipfade, Audit 0
  grep -qx 'IPAM_SECRET_DB_MIGRATE=ipam_db_migrate_password_v1' "$IPAM_HOME/config/ipam.env"
  grep -qx 'AUDIT_RETENTION_DAYS=0' "$IPAM_HOME/config/ipam.env"
  ! grep -q '_PASSWORD_FILE\|UPDATER_TOKEN_FILE' "$IPAM_HOME/config/ipam.env"
  grep -qx 'APP_REPLICAS=1' "$IPAM_HOME/config/ipam.env"

  # ipamctl install: Image per Digest, signiertes Manifest, Optionen
  line=$(grep -E ' install ' "$STUB_STATE/docker.log" | grep '^run ')
  [[ $line == *"ghcr.io/getzorma/ipam-updater@sha256:bbbb"* ]]
  [[ $line == *"--manifest "*"release.json"* ]]
  [[ $line == *"--signature "*"release.json.sig"* ]]
  [[ $line == *"/var/run/docker.sock:/var/run/docker.sock"* ]]
  [[ $line == *"-v $IPAM_HOME:$IPAM_HOME"* ]]
  [[ $line == *"--yes"* ]]

  # Erster Admin als lokales Konto: Job mit create-admin.mjs, Einmal-Link im Terminal
  grep -q 'service create' "$STUB_STATE/docker.log"
  grep -q 'create-admin.mjs --email admin@example.test --name Erika Admin --json' "$STUB_STATE/docker.log"
  [[ $output == *"https://ipam.test/invite/TOKEN123"* ]]
  [ -x "$IPAM_HOME/setup.sh" ]
}

@test "install: ohne Entra-Angaben wird Entra übersprungen (leere Werte, Platzhalter-Secret)" {
  run install_cmd
  [ "$status" -eq 0 ]
  grep -qx 'ENTRA_TENANT_ID=' "$IPAM_HOME/config/ipam.env"
  grep -qx 'ENTRA_CLIENT_ID=' "$IPAM_HOME/config/ipam.env"
  [ "$(tr -d '[:space:]' <"$IPAM_HOME/config/secrets/entra_client_secret")" = "" ]
}

@test "install: mit Entra-Angaben werden Tenant, Client und Secret übernommen" {
  printf 'geheimes-client-secret' >"$BATS_TEST_TMPDIR/entra.secret"
  export IPAM_ENTRA_TENANT_ID=11111111-2222-3333-4444-555555555555
  export IPAM_ENTRA_CLIENT_ID=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee
  export IPAM_ENTRA_CLIENT_SECRET_FILE="$BATS_TEST_TMPDIR/entra.secret"
  run install_cmd
  [ "$status" -eq 0 ]
  grep -qx 'ENTRA_TENANT_ID=11111111-2222-3333-4444-555555555555' "$IPAM_HOME/config/ipam.env"
  [ "$(cat "$IPAM_HOME/config/secrets/entra_client_secret")" = "geheimes-client-secret" ]
}

@test "install: Entra ohne Client-Secret wird abgelehnt (Exit 2)" {
  export IPAM_ENTRA_TENANT_ID=11111111-2222-3333-4444-555555555555
  export IPAM_ENTRA_CLIENT_ID=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee
  run install_cmd
  [ "$status" -eq 2 ]
  [[ $output == *"Client-Secret"* ]]
  [ ! -f "$IPAM_HOME/state/current.json" ]
}

@test "install: ungültige Entra-GUID wird abgelehnt" {
  export IPAM_ENTRA_TENANT_ID=kein-guid
  run install_cmd
  [ "$status" -eq 2 ]
}

@test "install: SMTP_SECURITY none | starttls | tls wird übernommen" {
  for mode in none starttls tls; do
    rm -rf "$IPAM_HOME" "$STUB_STATE"
    mkdir -p "$STUB_STATE"
    IPAM_SMTP_HOST=smtp.example.test IPAM_SMTP_SECURITY=$mode IPAM_SMTP_FROM="Zorma <ipam@example.test>" run install_cmd
    [ "$status" -eq 0 ]
    grep -qx "SMTP_SECURITY=$mode" "$IPAM_HOME/config/ipam.env"
    grep -qx 'SMTP_HOST=smtp.example.test' "$IPAM_HOME/config/ipam.env"
    grep -qx 'SMTP_FROM=Zorma <ipam@example.test>' "$IPAM_HOME/config/ipam.env"
  done
}

@test "install: Standard-Port folgt der Verschlüsselung" {
  IPAM_SMTP_HOST=smtp.example.test IPAM_SMTP_SECURITY=tls run install_cmd
  [ "$status" -eq 0 ]
  grep -qx 'SMTP_PORT=465' "$IPAM_HOME/config/ipam.env"
}

@test "install: ungültige SMTP_SECURITY wird abgelehnt" {
  IPAM_SMTP_HOST=smtp.example.test IPAM_SMTP_SECURITY=ssl run install_cmd
  [ "$status" -eq 2 ]
  [ ! -d "$IPAM_HOME/config" ]
}

@test "install: SMTP-Passwort kommt aus *_FILE und landet nur im Secret" {
  printf 'smtp-pw' >"$BATS_TEST_TMPDIR/smtp.pw"
  IPAM_SMTP_HOST=smtp.example.test IPAM_SMTP_USER=mailer IPAM_SMTP_PASSWORD_FILE="$BATS_TEST_TMPDIR/smtp.pw" run install_cmd
  [ "$status" -eq 0 ]
  [ "$(cat "$IPAM_HOME/config/secrets/smtp_password")" = "smtp-pw" ]
  ! grep -rq 'smtp-pw' "$IPAM_HOME/config/ipam.env"
  [[ $output != *"smtp-pw"* ]]
}

@test "install: Administrator mit IPAM_ADMIN_PASSWORD_FILE – Passwort als temporäres Secret, kein Link" {
  printf 'ein-langes-passwort' >"$BATS_TEST_TMPDIR/admin.pw"
  IPAM_ADMIN_PASSWORD_FILE="$BATS_TEST_TMPDIR/admin.pw" STUB_ADMIN_OUTPUT='{"ok":true,"userId":1,"inviteLink":null}' run install_cmd
  [ "$status" -eq 0 ]
  grep -q -- '--password-file /run/secrets/admin_password' "$STUB_STATE/docker.log"
  # das temporäre Secret ist wieder entfernt
  [ -z "$(ls "$STUB_STATE/secrets" | grep tmp_admin_pw || true)" ]
  [[ $output != *"ein-langes-passwort"* ]]
  [[ $output != *"invite"* ]]
}

@test "install: ist idempotent – zweiter Lauf erzeugt keine neuen Secrets und startet ipamctl nicht erneut" {
  run install_cmd
  [ "$status" -eq 0 ]
  before=$(sha256sum "$IPAM_HOME"/config/secrets/* | sha256sum)
  : >"$STUB_STATE/docker.log"
  run install_cmd
  [ "$status" -eq 0 ]
  after=$(sha256sum "$IPAM_HOME"/config/secrets/* | sha256sum)
  [ "$before" = "$after" ]
  ! grep -q '^swarm init' "$STUB_STATE/docker.log"
  ! grep -qE '^run .* install ' "$STUB_STATE/docker.log"
}

@test "install: unterbrochene Installation wird fortgesetzt, vorhandene Secrets bleiben" {
  STUB_IPAMCTL_RC=3 run install_cmd
  [ "$status" -eq 3 ]
  [ ! -f "$IPAM_HOME/state/current.json" ]
  before=$(cat "$IPAM_HOME/config/secrets/db_app_password")
  run install_cmd
  [ "$status" -eq 0 ]
  [ "$before" = "$(cat "$IPAM_HOME/config/secrets/db_app_password")" ]
}

@test "install: Exit-Code von ipamctl wird durchgereicht" {
  for rc in 3 4 5 6 7; do
    rm -rf "$IPAM_HOME" "$STUB_STATE"
    mkdir -p "$STUB_STATE"
    STUB_IPAMCTL_RC=$rc run install_cmd
    [ "$status" -eq "$rc" ]
  done
}

@test "install: manipuliertes Manifest wird vor dem Start abgelehnt (Exit 4), ipamctl läuft nicht" {
  cp -r "$FIXTURES" "$BATS_TEST_TMPDIR/fx"
  jq '.version = "1.3.0"' "$FIXTURES/1.3.0/release.json" | tr -d '\n' >"$BATS_TEST_TMPDIR/fx/1.3.0/release.json"
  FIXTURES="$BATS_TEST_TMPDIR/fx" run install_cmd
  [ "$status" -eq 4 ]
  [[ $output == *"Signatur"*"ungültig"* ]]
  ! grep -qE '^run ' "$STUB_STATE/docker.log"
}

@test "install: ohne eingebettete Release-Schlüssel (Platzhalter) wird abgelehnt" {
  unset IPAM_TRUSTED_KEYS_FILE
  run install_cmd
  [ "$status" -eq 4 ]
  [[ $output == *"kein Release-Schlüssel"* ]]
}

@test "install: Manifest mit fremder Registry oder Tag statt Digest wird abgelehnt" {
  mkdir -p "$BATS_TEST_TMPDIR/evil"
  jq '.images.app = "evil.example/ipam-app@sha256:\("a" * 64)"' "$FIXTURES/1.3.0/release.json" >"$BATS_TEST_TMPDIR/evil/release.json"
  sign_manifest "$FIXTURES/key.pem" "$BATS_TEST_TMPDIR/evil/release.json" "$BATS_TEST_TMPDIR/evil/release.json.sig"
  run install_cmd --manifest "$BATS_TEST_TMPDIR/evil/release.json" --signature "$BATS_TEST_TMPDIR/evil/release.json.sig"
  [ "$status" -eq 4 ]
  [[ $output == *"Registry"* ]]
  jq '.images.app = "ghcr.io/getzorma/ipam-app:latest"' "$FIXTURES/1.3.0/release.json" >"$BATS_TEST_TMPDIR/evil/release.json"
  sign_manifest "$FIXTURES/key.pem" "$BATS_TEST_TMPDIR/evil/release.json" "$BATS_TEST_TMPDIR/evil/release.json.sig"
  run install_cmd --manifest "$BATS_TEST_TMPDIR/evil/release.json" --signature "$BATS_TEST_TMPDIR/evil/release.json.sig"
  [ "$status" -eq 4 ]
  [[ $output == *"Digest"* ]]
}

@test "install: --version wählt eine bestimmte Version" {
  run install_cmd --version 1.2.0
  [ "$status" -eq 0 ]
  [ "$(jq -r .version "$IPAM_HOME/state/current.json")" = "1.2.0" ]
}

@test "install: lokales Manifest per --manifest/--signature" {
  run install_cmd --manifest "$FIXTURES/1.2.0/release.json" --signature "$FIXTURES/1.2.0/release.json.sig"
  [ "$status" -eq 0 ]
  [ "$(jq -r .version "$IPAM_HOME/state/current.json")" = "1.2.0" ]
  [ ! -s "$STUB_STATE/curl.log" ]
}

@test "install --dry-run: verändert nichts" {
  run install_cmd --dry-run
  [ "$status" -eq 0 ]
  [ ! -e "$IPAM_HOME" ]
  ! grep -qE '^(swarm init|secret create|stack deploy|service create|node update)' "$STUB_STATE/docker.log"
  ! grep -qE '^run ' "$STUB_STATE/docker.log"
  [[ $output == *"[dry-run]"* ]]
}

@test "install --dry-run auf bestehender Installation ändert keine Dateien" {
  install_fixture_state 1.1.0
  before=$(find "$IPAM_HOME" -type f -exec sha256sum {} + | sort | sha256sum)
  run install_cmd --dry-run
  [ "$status" -eq 0 ]
  after=$(find "$IPAM_HOME" -type f -exec sha256sum {} + | sort | sha256sum)
  [ "$before" = "$after" ]
}

@test "install: interaktiv – Fragen, Entra und SMTP werden übersprungen" {
  unset IPAM_DOMAIN IPAM_TLS_MODE IPAM_CHANNEL IPAM_ADMIN_EMAIL IPAM_ADMIN_NAME
  export IPAM_ASSUME_TTY=1
  # Reihenfolge der Fragen: Domain, TLS, URL, Kanal, SMTP?, Entra?, Cron, täglich, wöchentlich, age, Admin-E-Mail, Name, Start?
  run "$SETUP_SH" install <<'ANSWERS'
ipam.interaktiv.test
internal

stable
n
n
0 3 * * *


14

root@example.test

j
ANSWERS
  [ "$status" -eq 0 ]
  grep -qx 'IPAM_DOMAIN=ipam.interaktiv.test' "$IPAM_HOME/config/ipam.env"
  grep -qx 'BASE_URL=https://ipam.interaktiv.test' "$IPAM_HOME/config/ipam.env"
  grep -qx 'BACKUP_CRON=0 3 \* \* \*' "$IPAM_HOME/config/ipam.env"
  grep -qx 'ENTRA_TENANT_ID=' "$IPAM_HOME/config/ipam.env"
  grep -qx 'SMTP_HOST=' "$IPAM_HOME/config/ipam.env"
  grep -q 'create-admin.mjs --email root@example.test --name Administrator' "$STUB_STATE/docker.log"
}

@test "install: TLS_MODE=custom braucht Zertifikat und Schlüssel" {
  export IPAM_TLS_MODE=custom
  run install_cmd
  [ "$status" -eq 2 ]
  openssl req -x509 -newkey rsa:2048 -nodes -keyout "$BATS_TEST_TMPDIR/k.pem" -out "$BATS_TEST_TMPDIR/c.pem" -days 1 -subj /CN=ipam.test 2>/dev/null
  IPAM_TLS_CERT_FILE="$BATS_TEST_TMPDIR/c.pem" IPAM_TLS_KEY_FILE="$BATS_TEST_TMPDIR/k.pem" run install_cmd
  [ "$status" -eq 0 ]
  cmp "$BATS_TEST_TMPDIR/c.pem" "$IPAM_HOME/config/secrets/tls_cert"
}

@test "install: TLS_MODE=acme braucht eine E-Mail-Adresse" {
  export IPAM_TLS_MODE=acme
  run install_cmd
  [ "$status" -eq 2 ]
  IPAM_ACME_EMAIL=ops@example.test run install_cmd
  [ "$status" -eq 0 ]
  grep -qx 'ACME_EMAIL=ops@example.test' "$IPAM_HOME/config/ipam.env"
}

@test "install: http:// als BASE_URL ist außer für localhost nicht erlaubt" {
  IPAM_BASE_URL=http://ipam.test run install_cmd
  [ "$status" -eq 2 ]
}

@test "install: Domain mit Schema wird abgelehnt" {
  IPAM_DOMAIN=https://ipam.test run install_cmd
  [ "$status" -eq 2 ]
}

@test "install: Worker-Node im Swarm bricht ab (Exit 3)" {
  echo active >"$STUB_STATE/swarm"
  STUB_CONTROL_AVAILABLE=false run install_cmd
  [ "$status" -eq 3 ]
  [[ $output == *"Worker"* ]]
}

@test "install: --yes und --version wie im Upgrade-Test-Gerüst (scripts/ci/upgrade-test.sh)" {
  printf 'IPAM_DOMAIN=ipam.test\nIPAM_TLS_MODE=internal\nIPAM_CHANNEL=stable\nIPAM_ADMIN_EMAIL=ci@example.test\n' >"$BATS_TEST_TMPDIR/ci.env"
  unset IPAM_DOMAIN IPAM_TLS_MODE IPAM_CHANNEL IPAM_ADMIN_EMAIL IPAM_ADMIN_NAME
  run "$SETUP_SH" install --non-interactive --yes --version 1.1.0 --config "$BATS_TEST_TMPDIR/ci.env"
  [ "$status" -eq 0 ]
  [ "$(jq -r .version "$IPAM_HOME/state/current.json")" = "1.1.0" ]
}

@test "install: IPAM_TRUSTED_KEYS_FILE akzeptiert das JSON-Format von updater/keys/trusted-keys.json" {
  key=$(cut -d: -f2- "$FIXTURES/trusted-keys" | tail -n 1)
  printf '{"keys":[{"id":"test-key","key":"%s"}]}' "$key" >"$BATS_TEST_TMPDIR/keys.json"
  IPAM_TRUSTED_KEYS_FILE="$BATS_TEST_TMPDIR/keys.json" run install_cmd
  [ "$status" -eq 0 ]
  [[ $output == *"Signatur gültig"* ]]
}

@test "embed-keys.sh trägt Schlüssel aus trusted-keys.json in setup.sh ein, setup.sh bleibt gültig" {
  cp "$SETUP_SH" "$BATS_TEST_TMPDIR/setup.sh"
  key=$(cut -d: -f2- "$FIXTURES/trusted-keys" | tail -n 1)
  printf '{"keys":[{"id":"rel-1","key":"%s"}]}' "$key" >"$BATS_TEST_TMPDIR/keys.json"
  run "${BATS_TEST_DIRNAME}/../../deploy/embed-keys.sh" "$BATS_TEST_TMPDIR/keys.json" "$BATS_TEST_TMPDIR/setup.sh"
  [ "$status" -eq 0 ]
  grep -q "\"rel-1:$key\"" "$BATS_TEST_TMPDIR/setup.sh"
  ! grep -q PLACEHOLDER "$BATS_TEST_TMPDIR/setup.sh"
  bash -n "$BATS_TEST_TMPDIR/setup.sh"
  # damit eingebettet signierte Manifeste ohne IPAM_TRUSTED_KEYS_FILE
  unset IPAM_TRUSTED_KEYS_FILE
  run "$BATS_TEST_TMPDIR/setup.sh" install --non-interactive
  [ "$status" -eq 0 ]
  [[ $output == *"Signatur gültig (Schlüssel rel-1)"* ]]
}
