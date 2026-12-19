#!/usr/bin/env bash
# Löst die offiziellen Images (Caddy, MariaDB) aus scripts/ci/release-config.json zu
# unveränderlichen Digests auf und schreibt zusammen mit den eigenen Digests die Datei
# `images.json` für `release.ts manifest --images`.
#
#   scripts/ci/resolve-external-images.sh <app-digest-ref> <updater-digest-ref> <ausgabe.json>
#
# Beispiel: scripts/ci/resolve-external-images.sh \
#   ghcr.io/getzorma/ipam-app@sha256:… ghcr.io/getzorma/ipam-updater@sha256:… images.json
set -euo pipefail

if [ "$#" -ne 3 ]; then
  echo "Aufruf: $0 <app@sha256:…> <updater@sha256:…> <ausgabe.json>" >&2
  exit 64
fi
app="$1"
updater="$2"
out="$3"
config="$(dirname "$0")/release-config.json"

resolve() {
  local reference="$1" repository digest
  repository="${reference%%:*}"
  digest="$(docker buildx imagetools inspect "${reference}" --format '{{.Manifest.Digest}}')"
  case "${digest}" in
    sha256:*) ;;
    *)
      echo "Kein Digest für ${reference}: ${digest}" >&2
      exit 1
      ;;
  esac
  printf '%s@%s' "${repository}" "${digest}"
}

proxy_ref="$(jq -r '.external.proxy' "${config}")"
mariadb_ref="$(jq -r '.external.mariadb' "${config}")"

jq -n \
  --arg app "${app}" \
  --arg updater "${updater}" \
  --arg proxy "$(resolve "${proxy_ref}")" \
  --arg mariadb "$(resolve "${mariadb_ref}")" \
  '{app: $app, updater: $updater, proxy: $proxy, mariadb: $mariadb}' >"${out}"
echo "Images aufgelöst:"
jq . "${out}"
