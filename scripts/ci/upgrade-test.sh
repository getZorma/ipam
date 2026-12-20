#!/usr/bin/env bash
# Upgrade-Test N-1 → N (Plan B §4.3, Gerüst): installiert das letzte stabile Release mit
# `setup.sh --non-interactive` auf einem frischen Single-Node-Swarm, aktualisiert auf den
# Kandidaten, prüft Health, testet Rollback und Restore.
#
# Läuft auf einem frischen Linux-Runner/VM mit Docker und root-Rechten. Voraussetzungen
# (Umgebung):
#   CANDIDATE_VERSION   Version des Kandidaten (z. B. 1.4.0-beta.1)
#   IPAM_HOME           Host-Verzeichnis der Installation (Standard /opt/zorma-ipam)
#   IPAM_BASE_URL       öffentliche URL für den Test (Standard https://localhost)
# Das Gerüst ist bewusst eine dünne Schicht über `setup.sh`: alle Schritte sind deren Befehle,
# damit der Test genau den Weg prüft, den Betreiber gehen.
set -euo pipefail

: "${CANDIDATE_VERSION:?CANDIDATE_VERSION muss gesetzt sein}"
IPAM_HOME="${IPAM_HOME:-/opt/zorma-ipam}"
IPAM_BASE_URL="${IPAM_BASE_URL:-https://localhost}"
SETUP="${SETUP:-./setup.sh}"
export IPAM_HOME

step() { printf '\n::group::%s\n' "$*"; }
end() { printf '::endgroup::\n'; }

health() {
  # /api/health/ready ist von außen gesperrt; Prüfung über den App-Dienst im Stack.
  local expected="$1" body
  for _ in $(seq 1 30); do
    body="$(docker exec "$(docker ps -q --filter 'name=ipam_app' | head -n 1)" \
      node -e "fetch('http://127.0.0.1:3000/api/health/ready').then(r=>r.text()).then(console.log)" 2>/dev/null || true)"
    if printf '%s' "${body}" | jq -e --arg v "${expected}" \
      '.status == "ok" and .version == $v and .schemaCompatible == true' >/dev/null 2>&1; then
      echo "Health ok: ${expected}"
      return 0
    fi
    sleep 5
  done
  echo "Health nicht erreicht für ${expected}: ${body:-<keine Antwort>}" >&2
  return 1
}

if [ ! -x "${SETUP}" ]; then
  echo "setup.sh nicht gefunden (${SETUP}) – Upgrade-Test kann nicht laufen." >&2
  exit 66
fi

# Letztes stabiles Release (vor dem Kandidaten) aus dem Kanal-Index.
previous="${PREVIOUS_VERSION:-$(git tag --list 'v[0-9]*' --sort=-v:refname | grep -Ev -- '-beta\.' | head -n 1 | sed 's/^v//')}"
if [ -z "${previous}" ]; then
  echo "Kein stabiles Vorgänger-Release – Upgrade-Test übersprungen."
  exit 0
fi
echo "Upgrade-Test: ${previous} -> ${CANDIDATE_VERSION}"

step "Installation ${previous}"
"${SETUP}" install --non-interactive --yes --version "${previous}" --config "${CONFIG:-ci/upgrade-test.env}"
health "${previous}"
end

step "Update auf ${CANDIDATE_VERSION}"
"${SETUP}" update --non-interactive --yes --version "${CANDIDATE_VERSION}"
health "${CANDIDATE_VERSION}"
end

step "Rollback auf ${previous}"
"${SETUP}" rollback --non-interactive --yes
health "${previous}"
end

step "Backup und Restore"
"${SETUP}" backup --non-interactive
backup="$(find "${IPAM_HOME}/backups" -name '*.sql.zst*' -not -name '*.meta.json' | sort | tail -n 1)"
"${SETUP}" restore "${backup}" --non-interactive --yes
health "${previous}"
end

echo "Upgrade-Test bestanden."
