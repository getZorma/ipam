#!/usr/bin/env bats
# Aufruf, Optionen, Konfigurationsdatei, Versionsvergleich.

load helpers

setup_file() { make_release_fixtures "$BATS_FILE_TMPDIR/fixtures"; }
setup() { setup_sandbox; }

@test "--help zeigt die Befehle und endet mit 0" {
  run "$SETUP_SH" --help
  [ "$status" -eq 0 ]
  for cmd in install update status backup restore rollback config reset-admin export-keys uninstall; do
    [[ $output == *"$cmd"* ]]
  done
}

@test "ohne Befehl: Aufruffehler (Exit 2)" {
  run "$SETUP_SH"
  [ "$status" -eq 2 ]
}

@test "unbekannter Befehl und unbekannte Option: Exit 2" {
  run "$SETUP_SH" frobnicate
  [ "$status" -eq 2 ]
  run "$SETUP_SH" install --nope
  [ "$status" -eq 2 ]
}

@test "Option ohne Wert wird abgelehnt" {
  run "$SETUP_SH" update --version
  [ "$status" -eq 2 ]
}

@test "ungültige Version und ungültiger Kanal werden abgelehnt" {
  run "$SETUP_SH" update --version 1.2
  [ "$status" -eq 2 ]
  run "$SETUP_SH" update --channel nightly
  [ "$status" -eq 2 ]
}

@test "relativer IPAM_HOME wird abgelehnt" {
  run "$SETUP_SH" status --ipam-home relativ
  [ "$status" -eq 2 ]
}

@test "version_cmp: Beta liegt vor der stabilen Version, numerisch statt lexikalisch" {
  source "$SETUP_SH"
  [ "$(version_cmp 1.2.0 1.10.0)" = "-1" ]
  [ "$(version_cmp 1.2.0-beta.3 1.2.0)" = "-1" ]
  [ "$(version_cmp 1.2.0-beta.10 1.2.0-beta.9)" = "1" ]
  [ "$(version_cmp 2.0.0 2.0.0)" = "0" ]
  run valid_version "1.2"
  [ "$status" -ne 0 ]
}

@test "--config: Datei wird gelesen, Umgebungsvariablen haben Vorrang" {
  cat >"$BATS_TEST_TMPDIR/ipam.conf" <<'CONF'
# Kommentar
IPAM_DOMAIN = "aus-datei.test"
IPAM_TLS_MODE=internal
IPAM_CHANNEL=stable
CONF
  source "$SETUP_SH"
  unset IPAM_DOMAIN IPAM_TLS_MODE IPAM_CHANNEL
  export IPAM_TLS_MODE=off
  load_config_file "$BATS_TEST_TMPDIR/ipam.conf"
  [ "$IPAM_DOMAIN" = "aus-datei.test" ]
  [ "$IPAM_TLS_MODE" = "off" ]
  [ "$IPAM_CHANNEL" = "stable" ]
}

@test "--config: unbekannter Schlüssel und Syntaxfehler: Exit 2" {
  printf 'IPAM_UNBEKANNT=1\n' >"$BATS_TEST_TMPDIR/a.conf"
  run "$SETUP_SH" install --non-interactive --dry-run --config "$BATS_TEST_TMPDIR/a.conf"
  [ "$status" -eq 2 ]
  [[ $output == *"unbekannter Schlüssel"* ]]
  printf 'kaputt\n' >"$BATS_TEST_TMPDIR/b.conf"
  run "$SETUP_SH" install --non-interactive --dry-run --config "$BATS_TEST_TMPDIR/b.conf"
  [ "$status" -eq 2 ]
}

@test "status ohne Installation: Fehler mit Hinweis" {
  run "$SETUP_SH" status
  [ "$status" -eq 1 ]
  [[ $output == *"setup.sh install"* ]]
}

@test "Befehle, die root brauchen, brechen als Nicht-Root mit Exit 3 ab" {
  export IPAM_SKIP_PREFLIGHT=0
  export STUB_UID=1000
  run "$SETUP_SH" backup
  [ "$status" -eq 3 ]
}
