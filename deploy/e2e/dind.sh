#!/usr/bin/env bash
# End-to-End-Test von setup.sh + Stack + ipamctl auf einem isolierten Single-Node-Swarm in
# docker:dind (AP-B5/B7). Echte Images (App, Updater), echtes Caddy und MariaDB, lokale Registry.
#
#   bash deploy/e2e/dind.sh            # alles; räumt am Ende auf
#   KEEP=1 bash deploy/e2e/dind.sh     # dind-Container zum Nachsehen stehen lassen
#   PREVIOUS_REF=v1.3.0 bash deploy/e2e/dind.sh   # Upgrade-Test N-1 → N (siehe unten)
#
# Ablauf: setup.sh install --version 1.0.0 → Login-Seite → status → update auf 1.1.0 → rollback
# auf 1.0.0 → backup → restore → reset-admin → uninstall.
#
# Upgrade-Test N-1 → N ohne veröffentlichte Releases: Mit PREVIOUS_REF (Tag, Branch oder Commit)
# werden die Images der Version 1.0.0 und das setup.sh der Installation aus diesem Git-Stand
# gebaut, die Version 1.1.0 aus dem Arbeitsverzeichnis. Das Update läuft damit über echte
# Schema- und Code-Unterschiede; ohne PREVIOUS_REF stammen beide Versionen aus demselben Stand.
#
# Umgebung: DIND_NAME (Standard ipam-b5-dind), IMAGE_PREFIX (ipam-b5-e2e), WORK, HOST_HTTP,
# HOST_HTTPS – für parallele Läufe auf einem Rechner.
#
# Isolation: Swarm, Registry und Stack laufen nur im dind-Container. Auf dem Host entstehen
# ausschließlich Images mit dem Präfix `$IMAGE_PREFIX/` (werden am Ende entfernt). Der
# Registry-Container im dind beantwortet `ghcr.io` (Hosts-Eintrag + insecure-registry), damit die
# Manifeste echte `ghcr.io/getzorma/ipam-*@sha256:`-Referenzen enthalten. Es wird nichts auf dem
# Host-Docker deployt, kein Swarm auf dem Host initialisiert.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DIND="${DIND_NAME:-ipam-b5-dind}"
WORK="${WORK:-/tmp/ipam-b5-e2e}"
HOME_IN=/opt/zorma-ipam
PREFIX="${IMAGE_PREFIX:-ipam-b5-e2e}"
HOST_HTTPS="${HOST_HTTPS:-3211}"
HOST_HTTP="${HOST_HTTP:-3111}"
PASS=0
FAIL=0

log() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
ok() { PASS=$((PASS + 1)); printf '  \033[32m✔\033[0m %s\n' "$*"; }
bad() { FAIL=$((FAIL + 1)); printf '  \033[31m✘\033[0m %s\n' "$*"; }
check() { # check <beschreibung> <erwartet> <ist>
  if [ "$2" = "$3" ]; then ok "$1 ($3)"; else bad "$1: erwartet '$2', erhalten '$3'"; fi
}
d() { docker exec "$DIND" docker "$@"; }
di() { docker exec -i "$DIND" docker "$@"; }
dx() { docker exec "$DIND" bash -c "$*"; }

cleanup() {
  if [ "${KEEP:-0}" = "1" ]; then
    echo "KEEP=1 – $DIND bleibt bestehen (docker rm -fv $DIND)"
    return
  fi
  docker rm -fv "$DIND" >/dev/null 2>&1 || true
  docker images --format '{{.Repository}}:{{.Tag}}' | grep "^$PREFIX/" | xargs -r docker rmi -f >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

# Aufruf von setup.sh im dind mit der Testumgebung
SETUP_ENV="IPAM_SKIP_PREFLIGHT=1 IPAM_ALLOW_INSECURE_URLS=1 IPAM_TRUSTED_KEYS_FILE=$HOME_IN/trusted-keys.json \
IPAM_MANIFEST_BASE_URL=http://127.0.0.1:8099 IPAM_HOME=$HOME_IN"
setup() {
  local cmd
  cmd="$(printf '%q ' "$@")"
  docker exec "$DIND" bash -c "cd /root && env $SETUP_ENV $cmd 2>&1"
}

# ---------------------------------------------------------------------------------------
log "Vorbereitung"
docker rm -fv "$DIND" >/dev/null 2>&1 || true
rm -rf "$WORK" && mkdir -p "$WORK"
TRUSTED="$(node "$ROOT/updater/e2e/tools.mjs" keygen "$WORK/keys")"
printf '%s' "$TRUSTED" >"$WORK/trusted-keys.json"
ok "Testschlüssel erzeugt"

# Quellstand der Vorversion (N-1): ein anderer Git-Stand oder derselbe wie der Kandidat.
PREV_ROOT="$ROOT"
if [ -n "${PREVIOUS_REF:-}" ]; then
  PREV_ROOT="$WORK/previous-src"
  mkdir -p "$PREV_ROOT"
  git -C "$ROOT" archive --format=tar "$PREVIOUS_REF" | tar -x -C "$PREV_ROOT"
  ok "Vorversion aus $PREVIOUS_REF ($(git -C "$ROOT" rev-parse --short "$PREVIOUS_REF^{commit}"))"
fi
# Schemaversion = Anzahl der Migrationen des jeweiligen Stands (wie scripts/ci/release.ts).
schema_version() { find "$1/drizzle" -maxdepth 1 -name '[0-9][0-9][0-9][0-9]_*.sql' | wc -l | tr -d ' '; }
SCHEMA_PREV="$(schema_version "$PREV_ROOT")"
SCHEMA_NEXT="$(schema_version "$ROOT")"
[ "$SCHEMA_NEXT" -ge "$SCHEMA_PREV" ] || { echo "Kandidat hat weniger Migrationen als die Vorversion" >&2; exit 1; }
ok "Schemaversion: 1.0.0 = $SCHEMA_PREV, 1.1.0 = $SCHEMA_NEXT"

log "Images bauen (Host, Präfix $PREFIX/)"
build_updater() { # <version> <quellstand>
  docker build -q -f "$2/deploy/docker/updater.Dockerfile" --build-arg APP_VERSION="$1" \
    --build-arg IPAM_TRUSTED_KEYS_JSON="$TRUSTED" -t "$PREFIX/updater:$1" "$2" >/dev/null
}
build_app() { # <version> <quellstand>
  docker build -q -f "$2/deploy/docker/app.Dockerfile" --build-arg APP_VERSION="$1" \
    -t "$PREFIX/app:$1" "$2" >/dev/null
}
build_app 1.0.0 "$PREV_ROOT"
build_updater 1.0.0 "$PREV_ROOT"
build_app 1.1.0 "$ROOT"
build_updater 1.1.0 "$ROOT"
ok "App und Updater 1.0.0 / 1.1.0 gebaut"
check "Passwort-Sperrliste im App-Image 1.1.0" 1 "$(docker run --rm --entrypoint node "$PREFIX/app:1.1.0" --input-type=module \
  -e "const m = await import('/app/scripts/lib/password-blocklist.mjs'); console.log(m.loadPasswordBlocklist().size > 90000 ? 1 : 0)" 2>/dev/null || echo 0)"

log "dind mit Swarm-Vorbereitung, Registry und Web-Server starten"
docker run -d --privileged --name "$DIND" --add-host ghcr.io:127.0.0.1 -e DOCKER_TLS_CERTDIR= \
  -p "127.0.0.1:$HOST_HTTP:8080" -p "127.0.0.1:$HOST_HTTPS:8443" \
  docker:dind --insecure-registry ghcr.io >/dev/null
for _ in $(seq 1 60); do d info >/dev/null 2>&1 && break; sleep 1; done
d run -d --restart always -p 80:5000 --name registry registry:2 >/dev/null 2>&1 ||
  { docker save registry:2 | di load >/dev/null; d run -d --restart always -p 80:5000 --name registry registry:2 >/dev/null; }
for _ in $(seq 1 30); do docker exec "$DIND" wget -qO- http://ghcr.io/v2/ >/dev/null 2>&1 && break; sleep 1; done
docker exec "$DIND" apk add --no-cache bash jq openssl curl coreutils findutils util-linux grep sed gawk busybox-extras >/dev/null
ok "dind bereit (Registry unter ghcr.io, Werkzeuge für setup.sh)"

log "Images in die Registry im dind übertragen"
docker save "$PREFIX/updater:1.0.0" "$PREFIX/updater:1.1.0" "$PREFIX/app:1.0.0" "$PREFIX/app:1.1.0" | di load >/dev/null
declare -A REF
push() { # <name> <version>
  local target="ghcr.io/getzorma/ipam-$1:$2" digest
  d tag "$PREFIX/$1:$2" "$target"
  digest="$(d push "$target" | sed -n 's/.*digest: \(sha256:[a-f0-9]\{64\}\).*/\1/p' | tail -1)"
  REF["$1:$2"]="ghcr.io/getzorma/ipam-$1@$digest"
}
for v in 1.0.0 1.1.0; do push app "$v"; push updater "$v"; done
hub_ref() { docker image inspect "$1" --format '{{range .RepoDigests}}{{println .}}{{end}}' | head -1 | sed "s#^[^@]*@#docker.io/library/$2@#"; }
CADDY_REF="$(hub_ref caddy:2-alpine caddy)"
MARIADB_REF="$(hub_ref mariadb:11.8 mariadb)"
ok "Digests: app 1.0.0 = ${REF[app:1.0.0]#*@}"

log "Manifeste signieren, Kanal-Index bereitstellen"
manifest() { # <version> <minUpgradeFrom> <schemaVersion>
  node "$ROOT/updater/e2e/tools.mjs" manifest "$WORK/keys" "$WORK/www/releases/$1" "$(cat <<JSON
{"version":"$1","channel":"stable","minUpgradeFrom":"$2",
 "images":{"app":"${REF[app:$1]}","updater":"${REF[updater:$1]}","proxy":"$CADDY_REF","mariadb":"$MARIADB_REF"},
 "db":{"schemaVersion":$3,"reversible":true,"contract":false}}
JSON
)"
}
manifest 1.0.0 0.1.0 "$SCHEMA_PREV"
manifest 1.1.0 1.0.0 "$SCHEMA_NEXT"
mkdir -p "$WORK/www/channels"
jq -n '{schema:1, channel:"stable", updatedAt:"2026-12-19T10:00:00.000Z", latest:"1.1.0", releases:[
  {version:"1.1.0",publishedAt:"2026-12-19T10:00:00.000Z",minUpgradeFrom:"1.0.0",securityFix:false,contract:false,
   manifestUrl:"http://127.0.0.1:8099/releases/1.1.0/release.json",signatureUrl:"http://127.0.0.1:8099/releases/1.1.0/release.json.sig"},
  {version:"1.0.0",publishedAt:"2026-12-19T10:00:00.000Z",minUpgradeFrom:"0.1.0",securityFix:false,contract:false,
   manifestUrl:"http://127.0.0.1:8099/releases/1.0.0/release.json",signatureUrl:"http://127.0.0.1:8099/releases/1.0.0/release.json.sig"}]}' \
  >"$WORK/www/channels/stable.json"
docker cp "$WORK/www" "$DIND:/srv-www" >/dev/null
docker exec -d "$DIND" httpd -f -p 127.0.0.1:8099 -h /srv-www
docker exec "$DIND" mkdir -p "$HOME_IN/config"
docker cp "$WORK/trusted-keys.json" "$DIND:$HOME_IN/trusted-keys.json" >/dev/null
# Installiert wird mit dem setup.sh der Vorversion – wie bei einem Betreiber, der später aktualisiert.
docker cp "$PREV_ROOT/setup.sh" "$DIND:/root/setup.sh" >/dev/null
# Im dind belegt die Registry Port 80: der Proxy veröffentlicht 8080/8443 (Teil von ipam.env, bleibt erhalten).
docker exec "$DIND" sh -c "printf 'IPAM_HTTP_PORT=8080\nIPAM_HTTPS_PORT=8443\n' > $HOME_IN/config/ipam.env"
ok "Manifeste 1.0.0/1.1.0 signiert, Index unter http://127.0.0.1:8099 (im dind)"

# ---------------------------------------------------------------------------------------
log "setup.sh install (1.0.0)"
INSTALL_OUT="$(setup IPAM_DOMAIN=localhost IPAM_BASE_URL="https://localhost:$HOST_HTTPS" IPAM_TLS_MODE=internal \
  IPAM_ADMIN_EMAIL=admin@example.test IPAM_ADMIN_NAME=E2E-Admin bash ./setup.sh install --non-interactive --yes --version 1.0.0)" && RC=0 || RC=$?
printf '%s\n' "$INSTALL_OUT" | tail -25
check "install Exit-Code" 0 "$RC"
check "installierte Version" 1.0.0 "$(dx "jq -r .version $HOME_IN/state/current.json")"
case "$INSTALL_OUT" in *"/invite/"*) ok "Einmal-Link für den lokalen Administrator ausgegeben" ;; *) bad "kein Einmal-Link" ;; esac
check "ipam.env Rechte" 600 "$(dx "stat -c %a $HOME_IN/config/ipam.env")"
check "Ports aus ipam.env erhalten" 1 "$(dx "grep -c '^IPAM_HTTPS_PORT=8443' $HOME_IN/config/ipam.env")"

log "Login-Seite und Health von außen"
sleep 3
check "GET /login über Caddy (TLS internal)" 200 "$(curl -sk -o /dev/null -w '%{http_code}' "https://localhost:$HOST_HTTPS/login" || true)"
check "/api/health/ready von außen gesperrt" 404 "$(curl -sk -o /dev/null -w '%{http_code}' "https://localhost:$HOST_HTTPS/api/health/ready" || true)"
check "HSTS-Header" 1 "$(curl -skI "https://localhost:$HOST_HTTPS/login" | grep -ci '^strict-transport-security')"
READY="$(d exec "$(d ps -q --filter name=ipam_app | head -1)" node -e "fetch('http://127.0.0.1:3000/api/health/ready').then(r=>r.text()).then(console.log)")"
check "ready: status/version" "ok 1.0.0" "$(jq -r '"\(.status) \(.version)"' <<<"$READY")"

log "Datenbankrechte und Dienste"
DBX() { d exec "$(d ps -q --filter name=ipam_mariadb | head -1)" sh -c "mariadb -uroot -p\"\$(cat /run/secrets/db_root_password)\" -N -e \"$1\""; }
GRANTS="$(DBX "show grants for 'ipam_app'@'%'")"
# shellcheck disable=SC2016 # Backticks gehören zur SQL-Ausgabe
check "ipam_app auf audit_log nur SELECT, INSERT" 1 "$(grep -cF 'GRANT SELECT, INSERT ON `ipam`.`audit_log`' <<<"$GRANTS")"
# shellcheck disable=SC2016
check "ipam_app ohne Datenbankrecht" 0 "$(grep -cF 'ON `ipam`.*' <<<"$GRANTS" || true)"
check "Dienste laufen" "6" "$(d stack services ipam --format '{{.Replicas}}' | grep -cE '^([0-9])/\1$')"
check "App ohne Docker-Socket" 0 "$(d inspect "$(d ps -q --filter name=ipam_app | head -1)" --format '{{range .Mounts}}{{.Source}} {{end}}' | grep -c docker.sock || true)"
check "App read-only, non-root" "true 10001:10001" "$(d inspect "$(d ps -q --filter name=ipam_app | head -1)" --format '{{.HostConfig.ReadonlyRootfs}} {{.Config.User}}')"

log "setup.sh status"
STATUS="$(setup bash ./setup.sh status)" && RC=0 || RC=$?
check "status Exit-Code" 0 "$RC"
case "$STATUS" in *"1.0.0"*) ok "status zeigt 1.0.0" ;; *) bad "status ohne Version: $STATUS" ;; esac

# ---------------------------------------------------------------------------------------
log "setup.sh update auf 1.1.0"
# Das Update fährt der Betreiber mit dem setup.sh des neuen Release.
docker cp "$ROOT/setup.sh" "$DIND:/root/setup.sh" >/dev/null
UPDATE_OUT="$(setup bash ./setup.sh update --non-interactive --yes --version 1.1.0)" && RC=0 || RC=$?
printf '%s\n' "$UPDATE_OUT" | tail -20
check "update Exit-Code" 0 "$RC"
check "installierte Version" 1.1.0 "$(dx "jq -r .version $HOME_IN/state/current.json")"
check "Vorversion" 1.0.0 "$(dx "jq -r .version $HOME_IN/state/previous.json")"
sleep 3
check "GET /login nach Update" 200 "$(curl -sk -o /dev/null -w '%{http_code}' "https://localhost:$HOST_HTTPS/login" || true)"
READY="$(d exec "$(d ps -q --filter name=ipam_app | head -1)" node -e "fetch('http://127.0.0.1:3000/api/health/ready').then(r=>r.text()).then(console.log)")"
check "ready nach Update" "ok 1.1.0" "$(jq -r '"\(.status) \(.version)"' <<<"$READY")"
check "Pre-Update-Backup vorhanden" 1 "$(dx "ls $HOME_IN/backups/*.sql.zst* | wc -l | tr -d ' '")"
check "update erneut: nichts zu tun (Exit 8)" 8 "$(setup bash ./setup.sh update --non-interactive --yes --version 1.1.0 >/dev/null && echo 0 || echo $?)"

log "setup.sh rollback"
ROLLBACK_OUT="$(setup bash ./setup.sh rollback --non-interactive --yes)" && RC=0 || RC=$?
printf '%s\n' "$ROLLBACK_OUT" | tail -8
check "rollback Exit-Code" 0 "$RC"
check "installierte Version nach Rollback" 1.0.0 "$(dx "jq -r .version $HOME_IN/state/current.json")"
sleep 3
check "GET /login nach Rollback" 200 "$(curl -sk -o /dev/null -w '%{http_code}' "https://localhost:$HOST_HTTPS/login" || true)"

log "Backup, Restore, Admin-Link"
setup bash ./setup.sh backup --non-interactive >/dev/null && RC=0 || RC=$?
check "backup Exit-Code" 0 "$RC"
FILE="$(dx "ls -t $HOME_IN/backups/*.sql.zst | head -1")"
RESTORE_OUT="$(setup bash ./setup.sh restore "$FILE" --non-interactive --yes)" && RC=0 || RC=$?
printf '%s\n' "$RESTORE_OUT" | tail -6
check "restore Exit-Code" 0 "$RC"
sleep 3
check "GET /login nach Restore" 200 "$(curl -sk -o /dev/null -w '%{http_code}' "https://localhost:$HOST_HTTPS/login" || true)"
RESET="$(setup bash ./setup.sh reset-admin --non-interactive --email admin@example.test)" && RC=0 || RC=$?
[ "$RC" -eq 0 ] || printf '%s\n' "$RESET" | tail -15
check "reset-admin Exit-Code" 0 "$RC"
case "$RESET" in *"/invite/"*) ok "neuer Einmal-Link" ;; *) bad "kein Einmal-Link: $RESET" ;; esac

log "setup.sh config (Backup-Zeitplan) und uninstall"
setup bash ./setup.sh config set 'BACKUP_CRON=30 3 * * *' --non-interactive >/dev/null && RC=0 || RC=$?
check "config set Exit-Code" 0 "$RC"
check "BACKUP_CRON im Stack" 1 "$(d service inspect ipam_backup --format '{{json .Spec.TaskTemplate.ContainerSpec.Env}}' | grep -c '30 3 \* \* \*')"
UNINSTALL_OUT="$(setup bash ./setup.sh uninstall --non-interactive --yes --purge-data)" && RC=0 || RC=$?
[ "$RC" -eq 0 ] || printf '%s\n' "$UNINSTALL_OUT" | tail -15
check "uninstall Exit-Code" 0 "$RC"
check "Stack entfernt" 0 "$(d service ls --filter label=com.docker.stack.namespace=ipam -q | wc -l | tr -d ' ')"

printf '\n%d bestanden, %d fehlgeschlagen\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
