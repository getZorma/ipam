#!/usr/bin/env bash
# E2E-Test von ipamctl auf einem isolierten Single-Node-Swarm in docker:dind (AP-B6).
#
#   bash updater/e2e/dind.sh            # alles; räumt am Ende auf
#   KEEP=1 bash updater/e2e/dind.sh     # dind-Container zum Nachsehen stehen lassen
#
# Isolation: Swarm, Registry und Stack laufen ausschließlich im Container `ipam-b6-dind`.
# Auf dem Host werden nur Images mit dem Präfix `ipam-b6-e2e/` gebaut und am Ende entfernt.
# Die Registry im dind beantwortet `ghcr.io` (Hosts-Eintrag + insecure-registry), damit die
# Manifeste echte `ghcr.io/getzorma/ipam-*@sha256:`-Referenzen enthalten.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DIND=ipam-b6-dind
WORK="${WORK:-/tmp/ipam-b6-e2e}"
HOME_IN=/opt/zorma-ipam
PREFIX=ipam-b6-e2e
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

# ---------------------------------------------------------------------------------------
log "Vorbereitung"
docker rm -fv "$DIND" >/dev/null 2>&1 || true
rm -rf "$WORK" && mkdir -p "$WORK"
TRUSTED="$(node "$ROOT/updater/e2e/tools.mjs" keygen "$WORK/keys")"
ok "Testschlüssel erzeugt"

log "Images bauen (Host, Präfix $PREFIX/)"
build_updater() { # <version>
  docker build -q -f "$ROOT/deploy/docker/updater.Dockerfile" \
    --build-arg APP_VERSION="$1" \
    --build-arg STACK_FILE=updater/e2e/stack.yml \
    --build-arg IPAM_TRUSTED_KEYS_JSON="$TRUSTED" \
    -t "$PREFIX/updater:$1" "$ROOT" >/dev/null
}
build_app() { # <version> [build-arg …]
  local v="$1"
  shift
  docker build -q -f "$ROOT/updater/e2e/fake-app/Dockerfile" --build-arg APP_VERSION="$v" "$@" \
    -t "$PREFIX/app:$v" "$ROOT" >/dev/null
}
build_updater 1.0.0
build_updater 1.1.0
build_app 1.0.0
build_app 1.1.0
build_app 1.2.0 --build-arg FAIL_MIGRATE=1
build_app 1.3.0 --build-arg APP_HEALTHY=0
ok "Updater 1.0.0/1.1.0, App 1.0.0/1.1.0/1.2.0 (Migration scheitert)/1.3.0 (nie bereit)"

log "dind mit Swarm und Registry starten"
docker run -d --privileged --name "$DIND" --add-host ghcr.io:127.0.0.1 -e DOCKER_TLS_CERTDIR= \
  docker:29-dind --insecure-registry ghcr.io >/dev/null
for _ in $(seq 1 60); do d info >/dev/null 2>&1 && break; sleep 1; done
d swarm init >/dev/null
d run -d --restart always -p 80:5000 --name registry registry:2 >/dev/null
for _ in $(seq 1 30); do docker exec "$DIND" wget -qO- http://ghcr.io/v2/ >/dev/null 2>&1 && break; sleep 1; done
ok "Swarm aktiv, Registry unter ghcr.io"

log "Images in die Registry im dind übertragen"
docker save "$PREFIX/updater:1.0.0" "$PREFIX/updater:1.1.0" "$PREFIX/app:1.0.0" "$PREFIX/app:1.1.0" \
  "$PREFIX/app:1.2.0" "$PREFIX/app:1.3.0" | di load >/dev/null
declare -A REF
push() { # <name> <version>
  local target="ghcr.io/getzorma/ipam-$1:$2"
  d tag "$PREFIX/$1:$2" "$target"
  local digest
  digest="$(d push "$target" | sed -n 's/.*digest: \(sha256:[a-f0-9]\{64\}\).*/\1/p' | tail -1)"
  REF["$1:$2"]="ghcr.io/getzorma/ipam-$1@$digest"
}
for v in 1.0.0 1.1.0; do push updater "$v"; done
for v in 1.0.0 1.1.0 1.2.0 1.3.0; do push app "$v"; done
hub_ref() { docker image inspect "$1" --format '{{range .RepoDigests}}{{println .}}{{end}}' | head -1 | sed "s#^[^@]*@#docker.io/library/$2@#"; }
MARIADB_REF="$(hub_ref mariadb:11.8 mariadb)"
CADDY_REF="$(hub_ref caddy:2-alpine caddy)"
ok "Digests: app 1.0.0 = ${REF[app:1.0.0]#*@}"

log "Manifeste signieren"
manifest() { # <version> <app> <updater> <minUpgradeFrom> <reversible> <contract>
  node "$ROOT/updater/e2e/tools.mjs" manifest "$WORK/keys" "$WORK/releases/$1" "$(cat <<JSON
{"version":"$1","channel":"stable","minUpgradeFrom":"$4",
 "images":{"app":"${REF[app:$2]}","updater":"${REF[updater:$3]}","proxy":"$CADDY_REF","mariadb":"$MARIADB_REF"},
 "db":{"schemaVersion":2,"reversible":$5,"contract":$6}}
JSON
)"
}
manifest 1.0.0 1.0.0 1.0.0 0.1.0 true false
manifest 1.1.0 1.1.0 1.1.0 1.0.0 true false
manifest 1.2.0 1.2.0 1.1.0 1.0.0 true false
manifest 1.3.0 1.3.0 1.1.0 1.0.0 true false
# Gefälscht: 1.1.0-Manifest mit fremdem App-Image, Signatur des Originals.
mkdir -p "$WORK/releases/forged"
sed "s#${REF[app:1.1.0]}#${REF[app:1.3.0]}#" "$WORK/releases/1.1.0/release.json" >"$WORK/releases/forged/release.json"
cp "$WORK/releases/1.1.0/release.json.sig" "$WORK/releases/forged/release.json.sig"
ok "Manifeste 1.0.0–1.3.0 + gefälschtes Manifest"

log "IPAM_HOME und Secrets im dind"
docker exec "$DIND" mkdir -p "$HOME_IN/config" "$HOME_IN/state" "$HOME_IN/backups" "$HOME_IN/incoming"
docker cp "$WORK/releases/." "$DIND:$HOME_IN/incoming/" >/dev/null
docker cp "$ROOT/updater/e2e/tools.mjs" "$DIND:$HOME_IN/incoming/tools.mjs" >/dev/null
docker exec "$DIND" sh -c "cat > $HOME_IN/config/ipam.env <<'ENV'
UPDATE_CHANNEL=stable
IPAM_MIN_FREE_BYTES=0
IPAM_DEPLOY_TIMEOUT=300
IPAM_VERIFY_TIMEOUT=90
BACKUP_CRON=0 3 * * *
AUDIT_RETENTION_DAYS=0
ENV
chmod 600 $HOME_IN/config/ipam.env"
TOKEN="$(head -c 32 /dev/urandom | base64 | tr -d '\n')"
printf '%s' "root-$(head -c 12 /dev/urandom | base64 | tr -d '/+=\n')" | di secret create ipam_db_root_password_v1 - >/dev/null
printf '%s' "mig-$(head -c 12 /dev/urandom | base64 | tr -d '/+=\n')" | di secret create ipam_db_migrate_password_v1 - >/dev/null
printf '%s' "$TOKEN" | di secret create ipam_updater_token_v1 - >/dev/null
docker exec "$DIND" sh -c "printf '%s' '$TOKEN' > $HOME_IN/incoming/token && chmod 600 $HOME_IN/incoming/token"
ok "Konfiguration und Secrets angelegt"

# ipamctl wie setup.sh: einmaliger Container mit Socket und IPAM_HOME.
ipamctl() { # <updater-version> <args…>
  local v="$1"
  shift
  docker exec "$DIND" docker run --rm -v /var/run/docker.sock:/var/run/docker.sock -v "$HOME_IN:$HOME_IN" \
    -e IPAM_HOME="$HOME_IN" "${REF[updater:$v]}" "$@"
}
mf() { MF=(--manifest "$HOME_IN/incoming/$1/release.json" --signature "$HOME_IN/incoming/$1/release.json.sig"); }
api() { # <METHOD> <path> [body] [--replay]
  docker exec "$DIND" docker run --rm --network ipam_updater_net -v "$HOME_IN/incoming:/e2e:ro" \
    -e UPDATER_URL=http://ipam_updater:9000 -e UPDATER_TOKEN_FILE=/e2e/token \
    --entrypoint node "${REF[updater:1.1.0]}" /e2e/tools.mjs api "$@"
}
state_version() { docker exec "$DIND" sh -c "sed -n 's/.*\"version\": *\"\\([^\"]*\\)\".*/\\1/p' $HOME_IN/state/$1.json 2>/dev/null | head -1"; }
sql() { # <sql> – als root in der Stack-Datenbank (SQL über stdin, keine Quoting-Fallen)
  printf '%s' "$1" | docker exec -i "$DIND" sh -c \
    'docker exec -i $(docker ps -q -f name=ipam_mariadb | head -1) sh -c "mariadb -N -uroot -p\$(cat /run/secrets/db_root_password) ipam"'
}
wait_job() { # <jobId> → Ausgabe: letzter Ereignistyp
  local id="$1" since=0 out done=false
  for _ in $(seq 1 120); do
    # Während eines Deploys wird der updater-Dienst selbst ersetzt – kurz nicht erreichbar.
    if ! out="$(api GET "/v1/jobs/$id/events?since=$since&wait=20" 2>/dev/null)"; then sleep 3; continue; fi
    since="$(node -e 'const o=JSON.parse(process.argv[1]);process.stdout.write(String(o.body.lastSeq ?? 0))' "$out" 2>/dev/null || echo "$since")"
    done="$(node -e 'const o=JSON.parse(process.argv[1]);process.stdout.write(String(o.body.done))' "$out" 2>/dev/null || echo false)"
    [ "$done" = "true" ] && break
  done
  for _ in $(seq 1 30); do api GET /v1/status >/dev/null 2>&1 && break; sleep 2; done
  api GET "/v1/jobs/$id" | node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{const o=JSON.parse(s);process.stdout.write(o.body.status)})'
}

# ---------------------------------------------------------------------------------------
log "1. Gefälschtes Manifest wird abgelehnt (Exit 4, nichts verändert)"
set +e
mf forged; ipamctl 1.0.0 install "${MF[@]}" >/dev/null 2>&1
check "install mit gefälschtem Manifest" 4 "$?"
set -e
check "keine Dienste angelegt" 0 "$(d service ls -q | wc -l | tr -d ' ')"

log "2. Installation 1.0.0 (Swarm-Job, Übergabe an Job mit Netzanbindung)"
set +e
mf 1.0.0; ipamctl 1.0.0 install "${MF[@]}" | tee "$WORK/install.log" | sed 's/^/    /'
rc=${PIPESTATUS[0]}
set -e
check "install Exit-Code" 0 "$rc"
check "current.json" 1.0.0 "$(state_version current)"
check "Schema migriert (system_state.schema_meta vorhanden)" 1 "$(sql "SELECT COUNT(*) FROM system_state WHERE state_key='schema_meta'")"
if grep -q 'Fortsetzung in neuem Job-Container' "$WORK/install.log"; then ok "Übergabe an Job mit Netzanbindung"; else bad "keine Übergabe im Journal"; fi

log "3. Update 1.0.0 → 1.1.0 über ipamctl (setup.sh-Weg)"
sql "INSERT INTO system_state (state_key, value) VALUES ('e2e_marker', '\"vor-1.1.0\"')"
set +e
mf 1.1.0; ipamctl 1.0.0 update "${MF[@]}" | sed 's/^/    /'
rc=${PIPESTATUS[0]}
set -e
check "update Exit-Code" 0 "$rc"
check "current.json" 1.1.0 "$(state_version current)"
check "previous.json" 1.0.0 "$(state_version previous)"
check "Updater-Dienst ersetzt (Image 1.1.0)" "${REF[updater:1.1.0]}" "$(d service inspect ipam_updater --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}' | sed 's/:[^@]*@/@/')"
check "Wartungsmodus aus" false "$(sql "SELECT JSON_EXTRACT(value,'$.enabled') FROM system_state WHERE state_key='maintenance'")"
check "Pre-Update-Backup vorhanden" 1 "$(docker exec "$DIND" sh -c "ls $HOME_IN/backups/pre-update-1.0.0-1.1.0-*.sql.zst | wc -l" | tr -d ' ')"
set +e
mf 1.1.0; ipamctl 1.1.0 update "${MF[@]}" >/dev/null 2>&1
check "gleiche Version erneut ⇒ NOOP" 8 "$?"
mf 1.0.0; ipamctl 1.1.0 update "${MF[@]}" >/dev/null 2>&1
check "Downgrade ⇒ abgelehnt" 4 "$?"
set -e

log "4. Updater-API: HMAC, Replay, Whitelist"
for _ in $(seq 1 30); do api GET /v1/status >/dev/null 2>&1 && break; sleep 2; done
status="$(api GET /v1/status)"
check "GET /v1/status" 200 "$(node -e 'process.stdout.write(String(JSON.parse(process.argv[1]).status))' "$status")"
check "Status meldet 1.1.0" 1.1.0 "$(node -e 'process.stdout.write(String(JSON.parse(process.argv[1]).body.version))' "$status")"
replay="$(api GET /v1/status --replay)"
check "Replay derselben Anfrage" 401 "$(node -e 'process.stdout.write(String(JSON.parse(process.argv[1]).second.status))' "$replay")"
check "POST /v1/exec (nicht in der Whitelist)" 404 "$(api POST /v1/exec '{}' | node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>process.stdout.write(String(JSON.parse(s).status)))')"
unsigned="$(docker exec "$DIND" docker run --rm --network ipam_updater_net --entrypoint node "${REF[updater:1.1.0]}" -e 'fetch("http://ipam_updater:9000/v1/status").then(r=>console.log(r.status))')"
check "unsignierte Anfrage" 401 "$unsigned"

log "5. Update 1.1.0 → 1.2.0 über die API – Migration scheitert ⇒ Restore"
body="$(node -e 'const fs=require("fs");process.stdout.write(JSON.stringify({manifest:fs.readFileSync(process.argv[1],"utf8"),signature:fs.readFileSync(process.argv[2],"utf8").trim(),requestedBy:{via:"web",userId:1,label:"E2E Admin"}}))' "$WORK/releases/1.2.0/release.json" "$WORK/releases/1.2.0/release.json.sig")"
docker exec -i "$DIND" sh -c "cat > $HOME_IN/incoming/upd-1.2.0.json" <<<"$body"
start="$(docker exec "$DIND" docker run --rm --network ipam_updater_net -v "$HOME_IN/incoming:/e2e:ro" -e UPDATER_URL=http://ipam_updater:9000 -e UPDATER_TOKEN_FILE=/e2e/token --entrypoint sh "${REF[updater:1.1.0]}" -c 'node /e2e/tools.mjs api POST /v1/updates "$(cat /e2e/upd-1.2.0.json)"')"
check "POST /v1/updates" 202 "$(node -e 'process.stdout.write(String(JSON.parse(process.argv[1]).status))' "$start")"
job="$(node -e 'process.stdout.write(String(JSON.parse(process.argv[1]).body.jobId))' "$start")"
busy="$(docker exec "$DIND" docker run --rm --network ipam_updater_net -v "$HOME_IN/incoming:/e2e:ro" -e UPDATER_URL=http://ipam_updater:9000 -e UPDATER_TOKEN_FILE=/e2e/token --entrypoint sh "${REF[updater:1.1.0]}" -c 'node /e2e/tools.mjs api POST /v1/backups "{\"requestedBy\":{\"via\":\"web\",\"userId\":1,\"label\":\"x\"}}"')"
check "zweiter Job während des Updates ⇒ busy" 409 "$(node -e 'process.stdout.write(String(JSON.parse(process.argv[1]).status))' "$busy")"
check "Job-Ergebnis" rolled_back "$(wait_job "$job")"
check "current.json unverändert" 1.1.0 "$(state_version current)"
check "teilweise Migration zurückgerollt (half_migrated fehlt)" 0 "$(sql "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='ipam' AND table_name='half_migrated'")"
check "Daten aus der Zeit vor dem Update erhalten" '"vor-1.1.0"' "$(sql "SELECT value FROM system_state WHERE state_key='e2e_marker'")"
check "Wartungsmodus aus" false "$(sql "SELECT JSON_EXTRACT(value,'$.enabled') FROM system_state WHERE state_key='maintenance'")"

log "6. Update 1.1.0 → 1.3.0 über ipamctl – App wird nie bereit ⇒ Rollback der Images"
set +e
mf 1.3.0; ipamctl 1.1.0 update "${MF[@]}" | sed 's/^/    /'
rc=${PIPESTATUS[0]}
set -e
check "Exit-Code FAILED_ROLLED_BACK" 6 "$rc"
check "current.json unverändert" 1.1.0 "$(state_version current)"
check "App läuft wieder mit 1.1.0" "${REF[app:1.1.0]}" "$(d service inspect ipam_app --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}' | sed 's/:[^@]*@/@/')"

log "7. Manuelles Backup und Rollback auf 1.0.0 über die API"
for _ in $(seq 1 30); do api GET /v1/status >/dev/null 2>&1 && break; sleep 2; done
bak="$(api POST /v1/backups '{"requestedBy":{"via":"web","userId":1,"label":"E2E Admin"}}')"
check "POST /v1/backups" 202 "$(node -e 'process.stdout.write(String(JSON.parse(process.argv[1]).status))' "$bak")"
check "Backup-Job" succeeded "$(wait_job "$(node -e 'process.stdout.write(JSON.parse(process.argv[1]).body.jobId)' "$bak")")"
check "Rate-Limit für Backups" 429 "$(api POST /v1/backups '{"requestedBy":{"via":"web","userId":1,"label":"E2E Admin"}}' | node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>process.stdout.write(String(JSON.parse(s).status)))')"
wrong="$(api POST /v1/rollback '{"requestedBy":{"via":"web","userId":1,"label":"E2E"},"expectedPreviousVersion":"0.9.0"}')"
check "Rollback mit falscher Vorversion" 409 "$(node -e 'process.stdout.write(String(JSON.parse(process.argv[1]).status))' "$wrong")"
rb="$(api POST /v1/rollback '{"requestedBy":{"via":"web","userId":1,"label":"E2E"},"expectedPreviousVersion":"1.0.0"}')"
check "POST /v1/rollback" 202 "$(node -e 'process.stdout.write(String(JSON.parse(process.argv[1]).status))' "$rb")"
check "Rollback-Job" succeeded "$(wait_job "$(node -e 'process.stdout.write(JSON.parse(process.argv[1]).body.jobId)' "$rb")")"
check "current.json nach Rollback" 1.0.0 "$(state_version current)"

log "8. Status und Audit-Löschlauf"
ipamctl 1.0.0 status | sed 's/^/    /'
set +e
docker exec "$DIND" docker run --rm -v "$HOME_IN:$HOME_IN" -e IPAM_HOME="$HOME_IN" "${REF[updater:1.1.0]}" audit-purge --days 0 >/dev/null 2>&1
check "audit-purge mit 0 Tagen ⇒ NOOP" 8 "$?"
set -e

printf '\n\033[1mErgebnis: %d bestanden, %d fehlgeschlagen\033[0m\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
