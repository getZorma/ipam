#!/usr/bin/env bats
# Voraussetzungen: Betriebssystem, Architektur, Ressourcen, Ports, Docker.

load helpers

setup_file() { make_release_fixtures "$BATS_FILE_TMPDIR/fixtures"; }
setup() {
  setup_sandbox
  base_install_env
  export IPAM_MANIFEST_BASE_URL=https://example.test
  export IPAM_SKIP_PREFLIGHT=0
  printf 'MemTotal:        8000000 kB\n' >"$BATS_TEST_TMPDIR/meminfo"
  export IPAM_MEMINFO_FILE="$BATS_TEST_TMPDIR/meminfo"
  printf 'ID=ubuntu\nID_LIKE=debian\n' >"$BATS_TEST_TMPDIR/os-release"
  export IPAM_OS_RELEASE_FILE="$BATS_TEST_TMPDIR/os-release"
}

@test "Voraussetzungen erfüllt: install läuft durch" {
  run "$SETUP_SH" install --non-interactive
  [ "$status" -eq 0 ]
  [[ $output == *"Betriebssystem, Architektur, Ressourcen, Ports"* ]]
}

@test "RHEL-Familie wird unterstützt" {
  printf 'ID=rocky\nID_LIKE="rhel centos fedora"\n' >"$IPAM_OS_RELEASE_FILE"
  run "$SETUP_SH" install --non-interactive --dry-run
  [ "$status" -eq 0 ]
}

@test "nicht unterstütztes Betriebssystem ⇒ Exit 3" {
  printf 'ID=alpine\n' >"$IPAM_OS_RELEASE_FILE"
  run "$SETUP_SH" install --non-interactive
  [ "$status" -eq 3 ]
  [[ $output == *"Betriebssystem"* ]]
}

@test "zu wenig Arbeitsspeicher ⇒ Exit 3" {
  printf 'MemTotal:        1000000 kB\n' >"$IPAM_MEMINFO_FILE"
  run "$SETUP_SH" install --non-interactive
  [ "$status" -eq 3 ]
  [[ $output == *"Arbeitsspeicher"* ]]
}

@test "belegte Ports 80/443 ⇒ Exit 3" {
  STUB_BUSY_PORTS="80 443" run "$SETUP_SH" install --non-interactive
  [ "$status" -eq 3 ]
  [[ $output == *"Port 80"* && $output == *"Port 443"* ]]
}

@test "belegte Ports stören eine bestehende Installation nicht" {
  install_fixture_state 1.1.0
  STUB_BUSY_PORTS="80 443" run "$SETUP_SH" install --non-interactive --dry-run
  [ "$status" -eq 0 ]
}

@test "zu altes Docker ⇒ Exit 3" {
  STUB_DOCKER_VERSION=20.10.24 run "$SETUP_SH" install --non-interactive
  [ "$status" -eq 3 ]
  [[ $output == *"zu alt"* ]]
}

@test "kein Root ⇒ Exit 3" {
  STUB_UID=1000 run "$SETUP_SH" install --non-interactive
  [ "$status" -eq 3 ]
}
