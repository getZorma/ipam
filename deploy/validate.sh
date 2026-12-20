#!/usr/bin/env bash
# Prüft die Bereitstellungsdateien ohne Swarm und ohne Änderungen am Host (AP-B5):
#   - docker stack config  (Syntax, Variablen, Secrets, Configs von deploy/stack.yml)
#   - caddy validate       (Caddyfile in den Modi acme, internal, off; custom mit Platzhalterzertifikat)
#   - shellcheck           (Init- und Rechteskript)
# Aufruf: deploy/validate.sh   (benötigt docker; shellcheck optional)
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"
CADDY_IMAGE="${CADDY_IMAGE:-docker.io/library/caddy:2-alpine}"

echo "== docker stack config"
IPAM_VERSION=0.0.0 \
	IPAM_IMAGE_APP=ghcr.io/getzorma/ipam-app:test \
	IPAM_IMAGE_UPDATER=ghcr.io/getzorma/ipam-updater:test \
	IPAM_IMAGE_PROXY="$CADDY_IMAGE" \
	IPAM_IMAGE_MARIADB=docker.io/library/mariadb:11.8 \
	IPAM_HOME=/opt/zorma-ipam IPAM_DOMAIN=ipam.example.com BASE_URL=https://ipam.example.com \
	IPAM_BUNDLE_DIR="$PWD" \
	docker stack config --compose-file stack.yml >/dev/null
echo "ok"

echo "== Pflichtvariablen fehlen => Fehler"
if IPAM_VERSION=0.0.0 docker stack config --compose-file stack.yml >/dev/null 2>&1; then
	echo "stack.yml akzeptiert fehlende Pflichtvariablen" >&2
	exit 1
fi
echo "ok"

echo "== caddy validate"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$tmp/key" -out "$tmp/cert" -days 1 -subj "/CN=ipam.example.com" 2>/dev/null
for mode in acme custom internal off; do
	docker run --rm \
		-e IPAM_DOMAIN=ipam.example.com -e TLS_MODE="$mode" -e ACME_EMAIL=admin@example.com \
		-v "$PWD/caddy/Caddyfile:/etc/caddy/Caddyfile:ro" \
		-v "$tmp/cert:/run/secrets/tls_cert:ro" -v "$tmp/key:/run/secrets/tls_key:ro" \
		"$CADDY_IMAGE" caddy validate --config /etc/caddy/Caddyfile >/dev/null 2>&1 ||
		{
			echo "Caddyfile ungültig im Modus $mode" >&2
			exit 1
		}
	echo "ok: $mode"
done

if command -v shellcheck >/dev/null 2>&1; then
	echo "== shellcheck"
	shellcheck validate.sh embed-keys.sh e2e/dind.sh mariadb/sync-grants.sh mariadb/init/10-ipam-users.sh docker/ipamctl.sh
	echo "ok"
fi
