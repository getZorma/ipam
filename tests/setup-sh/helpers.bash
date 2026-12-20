# Gemeinsame Hilfen der bats-Tests von setup.sh (AP-B7).
#
# Die Tests laufen ohne Docker und ohne Root: `docker`, `curl`, `id`, `ss`, `getent` kommen als
# Attrappen aus tests/setup-sh/stubs/ (zuerst im PATH). jq und openssl sind echt – die
# Signaturprüfung des Manifests wird mit einem frisch erzeugten Ed25519-Schlüssel getestet.

SETUP_SH="${BATS_TEST_DIRNAME}/../../setup.sh"

# make_release_fixtures <verzeichnis>: Schlüssel, Manifeste 1.1.0 / 1.2.0 / 1.3.0 und Kanal-Index.
make_release_fixtures() {
  local dir=$1 v min
  mkdir -p "$dir"
  openssl genpkey -algorithm ed25519 -out "$dir/key.pem" 2>/dev/null
  local pub
  pub=$(openssl pkey -in "$dir/key.pem" -pubout -outform DER | tail -c 32 | base64)
  printf '# Testschlüssel\ntest-key:%s\n' "$pub" >"$dir/trusted-keys"

  local releases="[]"
  for v in 1.1.0 1.2.0 1.3.0; do
    min=1.1.0
    [[ $v == 1.3.0 ]] && min=1.2.0
    mkdir -p "$dir/$v"
    jq -n --arg v "$v" --arg min "$min" '{
      schema: 1, version: $v, channel: "stable", publishedAt: "2026-12-19T10:00:00.000Z",
      images: {
        app: "ghcr.io/getzorma/ipam-app@sha256:\("a" * 64)",
        updater: "ghcr.io/getzorma/ipam-updater@sha256:\("b" * 64)",
        proxy: "docker.io/library/caddy@sha256:\("c" * 64)",
        mariadb: "docker.io/library/mariadb@sha256:\("d" * 64)"
      },
      minUpgradeFrom: $min, minDockerVersion: "24.0",
      db: {schemaVersion: 2, reversible: true, contract: false},
      securityFix: false, changelog: "Version \($v): Änderungen"
    }' >"$dir/$v/release.json"
    sign_manifest "$dir/key.pem" "$dir/$v/release.json" "$dir/$v/release.json.sig"
    releases=$(jq --arg v "$v" --arg min "$min" '. + [{
      version: $v, publishedAt: "2026-12-19T10:00:00.000Z", minUpgradeFrom: $min,
      securityFix: false, contract: false,
      manifestUrl: "https://example.test/releases/\($v)/release.json",
      signatureUrl: "https://example.test/releases/\($v)/release.json.sig"
    }]' <<<"$releases")
  done
  jq -n --argjson r "$releases" '{
    schema: 1, channel: "stable", updatedAt: "2026-12-19T10:00:00.000Z",
    latest: "1.3.0", releases: ($r | reverse)
  }' >"$dir/index-stable.json"
}

# sign_manifest <schlüssel.pem> <datei> <signatur-ausgabe>
sign_manifest() {
  openssl pkeyutl -sign -inkey "$1" -rawin -in "$2" -out "$2.bin"
  base64 -w0 "$2.bin" >"$3"
  rm -f "$2.bin"
}

setup_sandbox() {
  export IPAM_HOME="$BATS_TEST_TMPDIR/home"
  export STUB_STATE="$BATS_TEST_TMPDIR/stub"
  export FIXTURES="$BATS_FILE_TMPDIR/fixtures"
  export IPAM_TRUSTED_KEYS_FILE="$FIXTURES/trusted-keys"
  export IPAM_SKIP_PREFLIGHT=1
  export IPAM_ALLOW_INSECURE_URLS=0
  PATH="${BATS_TEST_DIRNAME}/stubs:$PATH"
  mkdir -p "$STUB_STATE"
}

# Grundkonfiguration für nicht-interaktive Installationen.
base_install_env() {
  export IPAM_DOMAIN=ipam.test
  export IPAM_TLS_MODE=internal
  export IPAM_CHANNEL=stable
  export IPAM_ADMIN_EMAIL=admin@example.test
  export IPAM_ADMIN_NAME="Erika Admin"
}

# install_fixture_state <version>: simuliert eine fertige Installation (state/current.json, ipam.env, Secrets).
install_fixture_state() {
  local version=${1:-1.1.0} name
  mkdir -p "$IPAM_HOME/config/secrets" "$IPAM_HOME/state" "$IPAM_HOME/backups"
  jq '{version, channel, installedAt: "2026-12-01T10:00:00.000Z", manifestSha256: ("a" * 64), images, schemaVersion: .db.schemaVersion}' \
    "$FIXTURES/$version/release.json" >"$IPAM_HOME/state/current.json"
  cat >"$IPAM_HOME/config/ipam.env" <<EOF
IPAM_HOME=$IPAM_HOME
IPAM_DOMAIN=ipam.test
BASE_URL=https://ipam.test
TLS_MODE=internal
ACME_EMAIL=
UPDATE_CHANNEL=stable
UPDATE_MANIFEST_BASE_URL=https://example.test
IPAM_SECRETS_VERSION=v1
SMTP_HOST=
SMTP_SECURITY=starttls
BACKUP_CRON=0 2 * * *
EOF
  chmod 600 "$IPAM_HOME/config/ipam.env"
  for name in db_root_password db_app_password db_migrate_password app_secret_key app_encryption_key updater_token; do
    printf 'secret-%s' "$name" >"$IPAM_HOME/config/secrets/$name"
  done
  for name in smtp_password entra_client_secret tls_cert tls_key; do
    printf '\n' >"$IPAM_HOME/config/secrets/$name"
  done
  chmod 600 "$IPAM_HOME"/config/secrets/*
}

docker_log() { cat "$STUB_STATE/docker.log" 2>/dev/null || true; }
