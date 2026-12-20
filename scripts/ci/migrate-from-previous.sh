#!/usr/bin/env bash
# Migrations-Check „Vorrelease → aktuell“ (Plan B §4.3): Das Schema des letzten stabilen
# Releases wird eingespielt und danach mit den Migrationen des aktuellen Stands aktualisiert.
# So fällt auf, wenn eine Migration auf einem echten Bestand scheitert (nicht nur auf leerer DB).
#
#   DATABASE_URL=mysql://root:root@127.0.0.1:3306/ipam_prev scripts/ci/migrate-from-previous.sh
#
# Ohne veröffentlichtes Release (noch kein Tag `vX.Y.Z`) wird der Schritt übersprungen.
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL (leere, existierende Datenbank) muss gesetzt sein}"

previous="$(git tag --list 'v[0-9]*' --sort=-v:refname | grep -Ev -- '-beta\.' | head -n 1 || true)"
if [ -z "${previous}" ]; then
  echo "Kein veröffentlichtes Release gefunden – Check Vorrelease nach aktuell übersprungen."
  exit 0
fi

work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT

echo "Vorrelease: ${previous}"
git archive "${previous}" drizzle scripts | tar -x -C "${work}"

# Migrationsskript und Migrationen des Vorreleases, dann die aktuellen.
node "${work}/scripts/migrate.mjs" --dir "${work}/drizzle"
node scripts/migrate.mjs
node scripts/migrate.mjs --status
