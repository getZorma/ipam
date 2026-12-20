#!/usr/bin/env bash
# Zorma IPAM – setup.sh: Installation, Update und Betrieb (AP-B7).
#
#   setup.sh install [--config <datei>] [--non-interactive] [--dry-run] [--ipam-home <pfad>]
#   setup.sh update [--version X | --channel K] [--yes] [--dry-run]
#   setup.sh status | backup | rollback | config | export-keys | reset-admin | uninstall
#   setup.sh restore <datei>
#
# setup.sh ist ein dünner Auslöser: Die eigentliche Arbeit (Images ziehen, Migration, Deploy,
# Rollback, Backup/Restore) erledigt `ipamctl` aus dem Updater-Image – dieselbe Logik wie der
# Web-Updater. setup.sh bereitet vor (Voraussetzungen, Docker, Swarm, Secrets, Konfiguration),
# prüft die Signatur des Release-Manifests, startet `ipamctl` und reicht dessen Exit-Code durch.
# Es funktioniert auch, wenn App oder Updater-Service defekt sind (Rettungsweg).
#
# Verträge: docs/contracts/ipamctl.md (CLI, Exit-Codes), docs/betrieb/stack.md (Stack),
# docs/installation.md (Anwender). Vollständige Hilfe: setup.sh --help

set -Eeuo pipefail

readonly SETUP_VERSION="0.1.0"
readonly STACK_NAME="ipam"
readonly DEFAULT_IPAM_HOME="/opt/zorma-ipam"
readonly DEFAULT_MANIFEST_BASE_URL="https://github.com/getZorma/ipam/releases"
readonly MIN_DOCKER_MAJOR=24
readonly MIN_RAM_MB=1800
readonly MIN_DISK_MB=10240
readonly APP_UID=10001
# Bootstrap für die Signaturprüfung, falls das Host-OpenSSL älter als 3.0 ist (Ed25519 mit -rawin).
readonly BOOTSTRAP_IMAGE="${IPAM_BOOTSTRAP_IMAGE:-docker.io/alpine/openssl@sha256:72ac6c059a033219aa3360ed623af5f77e875f03e8ed652c6a122b40c940e272}"

# Exit-Codes: dieselben wie `ipamctl` (docs/contracts/ipamctl.md §2), setup.sh reicht sie durch.
readonly EX_OK=0 EX_ERROR=1 EX_USAGE=2 EX_PREFLIGHT=3 EX_MANIFEST=4 EX_BUSY=5 EX_NOOP=8

# --- Eingebettete öffentliche Release-Schlüssel (Ed25519, Base64 roh) ------------------------
# Format je Zeile: <id>:<base64>. Primärschlüssel + Offline-Reserve. Die Release-Pipeline (AP-B9)
# ersetzt den Block beim Veröffentlichen von setup.sh; Platzhalter (PLACEHOLDER-*) werden
# übersprungen, solange kein echter Schlüssel eingebettet ist.
# BEGIN EMBEDDED KEYS
EMBEDDED_KEYS=(
  "PLACEHOLDER-primary:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
  "PLACEHOLDER-offline:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
)
# END EMBEDDED KEYS

# --- Zustand --------------------------------------------------------------------------------
COMMAND=""
POSITIONALS=()
CTL_MOUNTS=()
NON_INTERACTIVE=false
ASSUME_YES=false
DRY_RUN=false
CONFIG_FILE=""
OPT_VERSION=""
OPT_CHANNEL=""
OPT_MANIFEST=""
OPT_SIGNATURE=""
OPT_OUTPUT=""
OPT_EMAIL=""
OPT_NAME=""
OPT_IDENTITY=""
OPT_PURGE_DATA=false
OPT_PURGE_HOME=false
OPT_JSON=false
IPAM_HOME="${IPAM_HOME:-}"
TMP_DIR=""

declare -A ENVF=()   # bestehende config/ipam.env
declare -A CFG=()    # neue Werte (ipam.env-Schlüssel)
declare -A SECRET_SRC=() # Secret-Name -> Quelldatei (nur geänderte/neue optionale Secrets)

# --- Ausgabe --------------------------------------------------------------------------------
if [[ -t 2 ]]; then
  C_RED=$'\033[31m' C_YEL=$'\033[33m' C_GRN=$'\033[32m' C_BLD=$'\033[1m' C_OFF=$'\033[0m'
else
  C_RED="" C_YEL="" C_GRN="" C_BLD="" C_OFF=""
fi

info() { printf '%s\n' "$*" >&2; }
step() { printf '%s==>%s %s\n' "$C_BLD" "$C_OFF" "$*" >&2; }
ok() { printf '%s✔%s %s\n' "$C_GRN" "$C_OFF" "$*" >&2; }
warn() { printf '%sWarnung:%s %s\n' "$C_YEL" "$C_OFF" "$*" >&2; }
err() { printf '%sFehler:%s %s\n' "$C_RED" "$C_OFF" "$*" >&2; }
die() {
  local code=$1
  shift
  err "$*"
  exit "$code"
}
plan() { printf '[dry-run] %s\n' "$*" >&2; }

cleanup() {
  if [[ -n $TMP_DIR && -d $TMP_DIR ]]; then
    rm -rf "$TMP_DIR"
  fi
}
trap cleanup EXIT
trap 'err "Abgebrochen."; exit 130' INT TERM

tmp_dir() {
  if [[ -z $TMP_DIR ]]; then
    TMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/ipam-setup.XXXXXX")
  fi
  printf '%s' "$TMP_DIR"
}

# Führt einen verändernden Befehl aus bzw. zeigt ihn bei --dry-run nur an.
mutate() {
  if $DRY_RUN; then
    plan "$*"
    return 0
  fi
  "$@"
}

is_interactive() {
  $NON_INTERACTIVE && return 1
  [[ ${IPAM_ASSUME_TTY:-} == 1 || -t 0 ]]
}

# --- Eingaben -------------------------------------------------------------------------------
# ask <variable> <frage> [<vorgabe>] [<prüf-regex>] [<fehlertext>]
# Reihenfolge: bereits gesetzter Wert (Umgebung/--config) → Rückfrage → Vorgabe.
ask() {
  local var=$1 prompt=$2 default=${3:-} regex=${4:-} message=${5:-Ungültige Eingabe.}
  local value=${!var:-}
  if [[ -z $value ]]; then
    if is_interactive; then
      while true; do
        if [[ -n $default ]]; then
          printf '%s [%s]: ' "$prompt" "$default" >&2
        else
          printf '%s: ' "$prompt" >&2
        fi
        IFS= read -r value || die "$EX_USAGE" "Eingabe beendet."
        [[ -z $value ]] && value=$default
        if [[ -z $value ]]; then
          warn "Eine Eingabe ist erforderlich."
          continue
        fi
        if [[ -n $regex && ! $value =~ $regex ]]; then
          warn "$message"
          continue
        fi
        break
      done
    else
      value=$default
      [[ -n $value ]] || die "$EX_USAGE" "Pflichtangabe fehlt: $prompt (Variable $var)"
    fi
  fi
  if [[ -n $regex && ! $value =~ $regex ]]; then
    die "$EX_USAGE" "$var: $message"
  fi
  printf -v "$var" '%s' "$value"
}

# ask_optional wie ask, aber leere Antwort ist erlaubt.
ask_optional() {
  local var=$1 prompt=$2 default=${3:-} regex=${4:-} message=${5:-Ungültige Eingabe.}
  local value=${!var:-}
  if [[ -z $value ]]; then
    if is_interactive; then
      while true; do
        if [[ -n $default ]]; then
          printf '%s [%s]: ' "$prompt" "$default" >&2
        else
          printf '%s (leer = nicht gesetzt): ' "$prompt" >&2
        fi
        IFS= read -r value || die "$EX_USAGE" "Eingabe beendet."
        [[ -z $value ]] && value=$default
        if [[ -n $value && -n $regex && ! $value =~ $regex ]]; then
          warn "$message"
          continue
        fi
        break
      done
    else
      value=$default
    fi
  fi
  if [[ -n $value && -n $regex && ! $value =~ $regex ]]; then
    die "$EX_USAGE" "$var: $message"
  fi
  printf -v "$var" '%s' "$value"
}

# ask_yes_no <frage> <vorgabe j|n>  → Rückgabe 0 = ja
ask_yes_no() {
  local prompt=$1 default=${2:-n} answer
  if $ASSUME_YES; then
    [[ $default == j ]] && return 0
    return 1
  fi
  if ! is_interactive; then
    [[ $default == j ]]
    return
  fi
  while true; do
    if [[ $default == j ]]; then
      printf '%s [J/n]: ' "$prompt" >&2
    else
      printf '%s [j/N]: ' "$prompt" >&2
    fi
    IFS= read -r answer || die "$EX_USAGE" "Eingabe beendet."
    answer=${answer:-$default}
    case ${answer,,} in
      j | ja | y | yes) return 0 ;;
      n | nein | no) return 1 ;;
    esac
  done
}

# confirm <frage> <auto|explicit>: Bestätigung vor einer Aktion.
#   --yes bestätigt immer; interaktiv wird gefragt (Vorgabe: nein);
#   nicht-interaktiv gilt `auto` als erteilt (der Aufruf ist die Absicht), `explicit` verlangt --yes.
confirm() {
  local prompt=$1 mode=${2:-explicit} answer
  $ASSUME_YES && return 0
  if is_interactive; then
    while true; do
      printf '%s [j/N]: ' "$prompt" >&2
      IFS= read -r answer || die "$EX_USAGE" "Eingabe beendet."
      case ${answer,,} in
        j | ja | y | yes) return 0 ;;
        "" | n | nein | no) return 1 ;;
      esac
    done
  fi
  [[ $mode == auto ]] && return 0
  die "$EX_USAGE" "Bestätigung erforderlich: mit --yes ausführen (nicht-interaktiv)."
}

# confirm_destructive <frage> <erwartete-eingabe>: verlangt Eintippen (außer --yes).
confirm_destructive() {
  local prompt=$1 expected=$2 answer
  $ASSUME_YES && return 0
  is_interactive || die "$EX_USAGE" "Bestätigung erforderlich: mit --yes bestätigen (nicht-interaktiv)."
  printf '%s\nZur Bestätigung "%s" eingeben: ' "$prompt" "$expected" >&2
  IFS= read -r answer || die "$EX_USAGE" "Eingabe beendet."
  [[ $answer == "$expected" ]] || die "$EX_ERROR" "Abgebrochen."
}

# read_secret_prompt <frage>  → Wert auf stdout
read_secret_prompt() {
  local value
  printf '%s: ' "$1" >&2
  IFS= read -rs value || die "$EX_USAGE" "Eingabe beendet."
  printf '\n' >&2
  printf '%s' "$value"
}

# --- Hilfsfunktionen ------------------------------------------------------------------------
has() { command -v "$1" >/dev/null 2>&1; }

path_in_home() { printf '%s/%s' "$IPAM_HOME" "$1"; }
env_file() { path_in_home config/ipam.env; }
secret_dir() { path_in_home config/secrets; }
state_dir() { path_in_home state; }
current_json() { path_in_home state/current.json; }

is_installed() { [[ -f $(current_json) ]]; }

require_installed() {
  is_installed || die "$EX_ERROR" "Keine Installation unter $IPAM_HOME gefunden (state/current.json fehlt). Zuerst: setup.sh install"
}

require_root() {
  [[ ${IPAM_SKIP_PREFLIGHT:-} == 1 ]] && return 0
  [[ $(id -u) -eq 0 ]] || die "$EX_PREFLIGHT" "setup.sh muss als root laufen (sudo ./setup.sh $COMMAND)."
}

# Versionsvergleich nach docs/contracts (X.Y.Z, X.Y.Z-beta.N; Beta liegt vor der stabilen Version).
version_key() {
  local v=$1
  if [[ $v =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-beta\.(0|[1-9][0-9]*))?$ ]]; then
    printf '%09d%09d%09d%09d' "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}" "${BASH_REMATCH[3]}" "${BASH_REMATCH[5]:-999999999}"
  else
    return 1
  fi
}

# version_cmp a b → gibt -1, 0 oder 1 aus
version_cmp() {
  local a b
  a=$(version_key "$1") || die "$EX_USAGE" "Ungültige Version: $1"
  b=$(version_key "$2") || die "$EX_USAGE" "Ungültige Version: $2"
  if [[ $a < $b ]]; then
    printf -- '-1'
  elif [[ $a > $b ]]; then
    printf '1'
  else
    printf '0'
  fi
}

valid_version() { version_key "$1" >/dev/null 2>&1; }

sha256_of() { sha256sum "$1" | awk '{print $1}'; }

random_hex() { openssl rand -hex "$1"; }
random_b64() { openssl rand -base64 "$1" | tr -d '\n'; }

# --- Konfigurationsdatei (--config) und ipam.env ---------------------------------------------
# Erlaubte Schlüssel der --config-Datei bzw. Umgebung (alles IPAM_*). Unbekannte werden abgelehnt.
readonly KNOWN_CONFIG_KEYS=(
  IPAM_HOME IPAM_DOMAIN IPAM_BASE_URL IPAM_TLS_MODE IPAM_ACME_EMAIL IPAM_TLS_CERT_FILE IPAM_TLS_KEY_FILE
  IPAM_CHANNEL IPAM_MANIFEST_BASE_URL
  IPAM_SMTP_HOST IPAM_SMTP_PORT IPAM_SMTP_USER IPAM_SMTP_PASSWORD_FILE IPAM_SMTP_FROM IPAM_SMTP_SECURITY
  IPAM_ENTRA_TENANT_ID IPAM_ENTRA_CLIENT_ID IPAM_ENTRA_CLIENT_SECRET_FILE
  IPAM_ADMIN_EMAIL IPAM_ADMIN_NAME IPAM_ADMIN_PASSWORD_FILE
  IPAM_BACKUP_CRON IPAM_BACKUP_RETENTION_DAILY IPAM_BACKUP_RETENTION_WEEKLY IPAM_BACKUP_AGE_RECIPIENTS
  IPAM_SWARM_ADVERTISE_ADDR IPAM_INSTALL_DOCKER IPAM_INSTALL_PACKAGES IPAM_EXPORT_PASSPHRASE_FILE
)

is_known_config_key() {
  local key
  for key in "${KNOWN_CONFIG_KEYS[@]}"; do
    [[ $key == "$1" ]] && return 0
  done
  return 1
}

# Liest KEY=VALUE-Zeilen; Umgebungsvariablen haben Vorrang vor der Datei.
load_config_file() {
  local file=$1 line key value lineno=0
  [[ -r $file ]] || die "$EX_USAGE" "Konfigurationsdatei nicht lesbar: $file"
  while IFS= read -r line || [[ -n $line ]]; do
    lineno=$((lineno + 1))
    line=${line%%$'\r'}
    [[ $line =~ ^[[:space:]]*(#.*)?$ ]] && continue
    if [[ ! $line =~ ^[[:space:]]*(IPAM_[A-Z0-9_]+)[[:space:]]*=(.*)$ ]]; then
      die "$EX_USAGE" "$file:$lineno: erwartet IPAM_NAME=Wert"
    fi
    key=${BASH_REMATCH[1]}
    value=${BASH_REMATCH[2]}
    # Führende/abschließende Leerzeichen und ein Paar Anführungszeichen entfernen.
    value=${value#"${value%%[![:space:]]*}"}
    value=${value%"${value##*[![:space:]]}"}
    if [[ $value =~ ^\"(.*)\"$ || $value =~ ^\'(.*)\'$ ]]; then
      value=${BASH_REMATCH[1]}
    fi
    is_known_config_key "$key" || die "$EX_USAGE" "$file:$lineno: unbekannter Schlüssel $key"
    if [[ -z ${!key:-} ]]; then
      declare -gx "$key=$value"
    fi
  done <"$file"
}

# Auch die Umgebung wird auf Tippfehler geprüft (IPAM_*-Variablen, die setup.sh nicht kennt, sind
# oft verrutschte Schlüssel). Intern genutzte Variablen sind ausgenommen.
check_env_keys() {
  local name
  while IFS= read -r name; do
    case $name in
      IPAM_HOME | IPAM_ASSUME_TTY | IPAM_SKIP_PREFLIGHT | IPAM_TRUSTED_KEYS_FILE | IPAM_MANIFEST_FILE | IPAM_SIGNATURE_FILE | IPAM_BOOTSTRAP_IMAGE | IPAM_ALLOW_INSECURE_URLS | IPAM_OS_RELEASE_FILE | IPAM_MEMINFO_FILE) continue ;;
    esac
    is_known_config_key "$name" || warn "Unbekannte Variable $name wird ignoriert."
  done < <(compgen -e | grep '^IPAM_' || true)
}

env_load() {
  ENVF=()
  local file line
  file=$(env_file)
  [[ -f $file ]] || return 0
  while IFS= read -r line || [[ -n $line ]]; do
    [[ $line =~ ^([A-Z][A-Z0-9_]*)=(.*)$ ]] || continue
    ENVF[${BASH_REMATCH[1]}]=${BASH_REMATCH[2]}
  done <"$file"
}

# Reihenfolge der Schlüssel in ipam.env (restliche Schlüssel, z. B. von ipamctl, folgen alphabetisch).
readonly ENV_KEY_ORDER=(
  IPAM_HOME IPAM_DOMAIN BASE_URL TLS_MODE ACME_EMAIL TRUST_PROXY_HOPS LOG_LEVEL
  UPDATE_CHANNEL UPDATE_CHECK_ENABLED UPDATE_MANIFEST_BASE_URL IPAM_SECRETS_VERSION IPAM_SECRET_DB_MIGRATE APP_REPLICAS
  IPAM_HTTP_PORT IPAM_HTTPS_PORT
  SMTP_HOST SMTP_PORT SMTP_USER SMTP_FROM SMTP_SECURITY
  ENTRA_TENANT_ID ENTRA_CLIENT_ID
  BACKUP_CRON BACKUP_RETENTION_DAILY BACKUP_RETENTION_WEEKLY BACKUP_AGE_RECIPIENTS AUDIT_RETENTION_DAYS
)

# env_write: schreibt ENVF (nach CFG-Übernahme) atomar mit Rechten 0600.
env_write() {
  local file dir tmp key
  file=$(env_file)
  dir=$(dirname "$file")
  if $DRY_RUN; then
    plan "schreibe $file ($(printf '%s ' "${!ENVF[@]}" | wc -w) Schlüssel)"
    return 0
  fi
  install -d -m 0755 "$IPAM_HOME" "$dir"
  tmp=$(mktemp "$dir/.ipam.env.XXXXXX")
  chmod 0600 "$tmp"
  {
    printf '# Zorma IPAM – Konfiguration (von setup.sh erzeugt, setup.sh config ändert sie).\n'
    printf '# Format: SCHLÜSSEL=Wert, ohne Anführungszeichen, bis zum Zeilenende. Keine Passwörter hier:\n'
    printf '# Secrets liegen unter config/secrets/ und als Docker Secrets.\n'
    local -A written=()
    for key in "${ENV_KEY_ORDER[@]}"; do
      if [[ -v ENVF[$key] ]]; then
        printf '%s=%s\n' "$key" "${ENVF[$key]}"
        written[$key]=1
      fi
    done
    for key in $(printf '%s\n' "${!ENVF[@]}" | sort); do
      [[ -v written[$key] ]] && continue
      printf '%s=%s\n' "$key" "${ENVF[$key]}"
    done
  } >"$tmp"
  mv -f "$tmp" "$file"
}

# set_cfg <ipam.env-schlüssel> <wert>: merkt einen Wert für ipam.env vor.
set_cfg() {
  [[ $2 != *$'\n'* ]] || die "$EX_USAGE" "Wert für $1 enthält einen Zeilenumbruch."
  CFG[$1]=$2
}

# apply_cfg: übernimmt CFG in ENVF und gibt die geänderten Schlüssel aus (Diff).
apply_cfg() {
  local key old
  for key in $(printf '%s\n' "${!CFG[@]}" | sort); do
    old=${ENVF[$key]-}
    if [[ ! -v ENVF[$key] ]]; then
      info "  + $key=${CFG[$key]}"
    elif [[ $old != "${CFG[$key]}" ]]; then
      info "  ~ $key: $old -> ${CFG[$key]}"
    fi
    ENVF[$key]=${CFG[$key]}
  done
}

# --- Voraussetzungen ------------------------------------------------------------------------
detect_pkg_manager() {
  if has apt-get; then
    printf 'apt'
  elif has dnf; then
    printf 'dnf'
  elif has yum; then
    printf 'yum'
  fi
}

ensure_tools() {
  local missing=() tool
  for tool in curl jq openssl; do
    has "$tool" || missing+=("$tool")
  done
  ((${#missing[@]} == 0)) && return 0
  local manager
  manager=$(detect_pkg_manager)
  [[ -n $manager ]] || die "$EX_PREFLIGHT" "Fehlende Programme: ${missing[*]} – bitte installieren."
  local cmd
  case $manager in
    apt) cmd="apt-get install -y ${missing[*]}" ;;
    dnf) cmd="dnf install -y ${missing[*]}" ;;
    yum) cmd="yum install -y ${missing[*]}" ;;
  esac
  if $DRY_RUN; then
    plan "$cmd"
    return 0
  fi
  if [[ ${IPAM_INSTALL_PACKAGES:-} == true ]] || ask_yes_no "Fehlende Programme installieren (${missing[*]})?" n; then
    step "Installiere ${missing[*]}"
    [[ $manager == apt ]] && apt-get update -qq
    # shellcheck disable=SC2086 # Paketliste ist bewusst aufgeteilt
    $cmd
  else
    die "$EX_PREFLIGHT" "Fehlende Programme: ${missing[*]}. Installation mit: $cmd (oder IPAM_INSTALL_PACKAGES=true)"
  fi
}

check_os() {
  local file=${IPAM_OS_RELEASE_FILE:-/etc/os-release} id="" like=""
  if [[ -r $file ]]; then
    # shellcheck source=/dev/null
    id=$(. "$file" && printf '%s' "${ID:-}")
    # shellcheck source=/dev/null
    like=$(. "$file" && printf '%s' "${ID_LIKE:-}")
  fi
  local family=" $id $like "
  case $family in
    *" debian "* | *" ubuntu "* | *" rhel "* | *" centos "* | *" fedora "* | *" rocky "* | *" almalinux "*) return 0 ;;
  esac
  err "Nicht unterstütztes Betriebssystem (${id:-unbekannt}). Unterstützt: Debian, Ubuntu, RHEL-Familie."
  return 1
}

check_arch() {
  case $(uname -m) in
    x86_64 | amd64 | aarch64 | arm64) return 0 ;;
  esac
  err "Nicht unterstützte Architektur $(uname -m) (amd64 und arm64)."
  return 1
}

check_resources() {
  local file=${IPAM_MEMINFO_FILE:-/proc/meminfo} ram_kb=0 ram_mb dir free_mb ok=0
  if [[ -r $file ]]; then
    ram_kb=$(awk '/^MemTotal:/ {print $2}' "$file")
  fi
  ram_mb=$((ram_kb / 1024))
  if ((ram_mb < MIN_RAM_MB)); then
    err "Zu wenig Arbeitsspeicher: ${ram_mb} MB (mindestens ${MIN_RAM_MB} MB)."
    ok=1
  fi
  dir=$IPAM_HOME
  while [[ ! -d $dir && $dir != / ]]; do dir=$(dirname "$dir"); done
  free_mb=$(df -Pm "$dir" | awk 'NR==2 {print $4}')
  if ((${free_mb:-0} < MIN_DISK_MB)); then
    err "Zu wenig freier Plattenplatz unter $dir: ${free_mb:-0} MB (mindestens ${MIN_DISK_MB} MB)."
    ok=1
  fi
  return "$ok"
}

port_in_use() {
  has ss || return 1
  [[ -n $(ss -Hltn "sport = :$1" 2>/dev/null) ]]
}

check_ports() {
  local port bad=0
  for port in 80 443; do
    if port_in_use "$port"; then
      err "Port $port ist belegt (Caddy braucht 80 und 443 auf dem Host)."
      bad=1
    fi
  done
  return "$bad"
}

check_dns() {
  local host=${1%%:*}
  [[ $host =~ ^[0-9.]+$ || $host == localhost ]] && return 0
  if ! getent hosts "$host" >/dev/null 2>&1; then
    warn "Der Name $host löst nicht auf. Für Let's Encrypt (TLS_MODE=acme) muss er auf diesen Server zeigen."
  fi
  return 0
}

preflight() {
  [[ ${IPAM_SKIP_PREFLIGHT:-} == 1 ]] && {
    warn "Preflight übersprungen (IPAM_SKIP_PREFLIGHT=1)."
    return 0
  }
  step "Voraussetzungen prüfen"
  local failed=0
  check_os || failed=1
  check_arch || failed=1
  check_resources || failed=1
  if ! is_installed; then
    check_ports || failed=1
  fi
  ((failed == 0)) || die "$EX_PREFLIGHT" "Voraussetzungen nicht erfüllt."
  ok "Betriebssystem, Architektur, Ressourcen, Ports"
}

docker_major() {
  local version
  version=$(docker version --format '{{.Server.Version}}' 2>/dev/null || true)
  [[ $version =~ ^([0-9]+)\. ]] || return 1
  printf '%s' "${BASH_REMATCH[1]}"
}

ensure_docker() {
  step "Docker prüfen"
  local major
  if has docker && major=$(docker_major); then
    ((major >= MIN_DOCKER_MAJOR)) || die "$EX_PREFLIGHT" "Docker $major ist zu alt (mindestens $MIN_DOCKER_MAJOR)."
    ok "Docker Engine $major"
    return 0
  fi
  if has docker; then
    die "$EX_PREFLIGHT" "Docker ist installiert, aber der Daemon antwortet nicht (systemctl start docker)."
  fi
  if $DRY_RUN; then
    plan "Docker Engine installieren (https://get.docker.com)"
    return 0
  fi
  if [[ ${IPAM_INSTALL_DOCKER:-} == true ]] || ask_yes_no "Docker ist nicht installiert. Docker Engine aus dem offiziellen Repository (get.docker.com) installieren?" n; then
    local script
    script="$(tmp_dir)/get-docker.sh"
    curl -fsSL --proto '=https' --tlsv1.2 -o "$script" https://get.docker.com
    sh "$script"
    systemctl enable --now docker >/dev/null 2>&1 || true
    major=$(docker_major) || die "$EX_PREFLIGHT" "Docker-Installation fehlgeschlagen."
    ok "Docker Engine $major installiert"
  else
    die "$EX_PREFLIGHT" "Docker fehlt. Installation: https://docs.docker.com/engine/install/ (oder IPAM_INSTALL_DOCKER=true)."
  fi
}

ensure_swarm() {
  step "Swarm prüfen"
  local state control node
  state=$(docker info --format '{{.Swarm.LocalNodeState}}' 2>/dev/null || true)
  case $state in
    active)
      control=$(docker info --format '{{.Swarm.ControlAvailable}}' 2>/dev/null || true)
      [[ $control == true ]] || die "$EX_PREFLIGHT" "Dieser Knoten ist ein Swarm-Worker. setup.sh muss auf einem Manager laufen."
      ;;
    inactive | "")
      if $DRY_RUN; then
        plan "docker swarm init"
        plan "docker node update --label-add ipam.db=true <node>"
        return 0
      fi
      info "Swarm ist nicht aktiv – initialisiere einen Single-Node-Swarm."
      if [[ -n ${IPAM_SWARM_ADVERTISE_ADDR:-} ]]; then
        docker swarm init --advertise-addr "$IPAM_SWARM_ADVERTISE_ADDR" >/dev/null ||
          die "$EX_PREFLIGHT" "docker swarm init fehlgeschlagen."
      else
        docker swarm init >/dev/null ||
          die "$EX_PREFLIGHT" "docker swarm init fehlgeschlagen (mehrere Netzwerkadressen? IPAM_SWARM_ADVERTISE_ADDR setzen)."
      fi
      ;;
    *) die "$EX_PREFLIGHT" "Swarm-Zustand '$state' wird nicht unterstützt." ;;
  esac
  node=$(docker info --format '{{.Swarm.NodeID}}' 2>/dev/null || true)
  if [[ -n $node ]]; then
    mutate docker node update --label-add ipam.db=true "$node" >/dev/null || true
  fi
  ok "Swarm (Manager, Label ipam.db=true)"
}

# --- Einstellungen erfassen --------------------------------------------------------------------
readonly RE_DOMAIN='^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?$'
readonly RE_EMAIL='^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
readonly RE_GUID='^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
readonly RE_PORT='^[0-9]{1,5}$'
readonly RE_INT='^[0-9]+$'
readonly RE_CRON='^([^[:space:]]+[[:space:]]+){4}[^[:space:]]+$'

# secret_from_file <name> <datei>: merkt eine Quelldatei für ein optionales Secret vor.
secret_from_file() {
  [[ -r $2 ]] || die "$EX_USAGE" "Datei nicht lesbar: $2"
  SECRET_SRC[$1]=$2
}

collect_domain_tls() {
  local default_domain=${ENVF[IPAM_DOMAIN]-} default_url
  step "Adresse und TLS"
  ask IPAM_DOMAIN "Domain der Installation (ohne https://), z. B. ipam.example.com" "$default_domain" "$RE_DOMAIN" \
    "Erwartet einen Hostnamen (optional mit :Port), keine URL."
  ask IPAM_TLS_MODE "TLS-Modus (acme = Let's Encrypt, custom = eigenes Zertifikat, internal = selbstsigniert, off = hinter eigenem Proxy)" \
    "${ENVF[TLS_MODE]:-acme}" '^(acme|custom|internal|off)$' "Erlaubt: acme, custom, internal, off."
  case $IPAM_TLS_MODE in
    acme)
      ask IPAM_ACME_EMAIL "E-Mail für Let's Encrypt (Ablaufwarnungen)" "${ENVF[ACME_EMAIL]-}" "$RE_EMAIL" "Ungültige E-Mail-Adresse."
      set_cfg ACME_EMAIL "$IPAM_ACME_EMAIL"
      ;;
    custom)
      ask IPAM_TLS_CERT_FILE "Pfad zum Zertifikat (PEM, inkl. Kette)" "" "^/" "Absoluter Pfad erwartet."
      ask IPAM_TLS_KEY_FILE "Pfad zum privaten Schlüssel (PEM)" "" "^/" "Absoluter Pfad erwartet."
      [[ -r $IPAM_TLS_CERT_FILE && -r $IPAM_TLS_KEY_FILE ]] || die "$EX_USAGE" "Zertifikat oder Schlüssel nicht lesbar."
      openssl x509 -noout -in "$IPAM_TLS_CERT_FILE" 2>/dev/null || die "$EX_USAGE" "Kein gültiges PEM-Zertifikat: $IPAM_TLS_CERT_FILE"
      secret_from_file tls_cert "$IPAM_TLS_CERT_FILE"
      secret_from_file tls_key "$IPAM_TLS_KEY_FILE"
      set_cfg ACME_EMAIL "${ENVF[ACME_EMAIL]-}"
      ;;
    *) set_cfg ACME_EMAIL "${ENVF[ACME_EMAIL]-}" ;;
  esac
  default_url=${ENVF[BASE_URL]:-https://$IPAM_DOMAIN}
  ask IPAM_BASE_URL "Öffentliche URL" "$default_url" '^https?://[^/[:space:]]+$' "Erwartet https://host[:port] ohne Pfad."
  if [[ $IPAM_BASE_URL == http://* && $IPAM_BASE_URL != http://localhost* && $IPAM_BASE_URL != http://127.0.0.1* ]]; then
    die "$EX_USAGE" "BASE_URL muss https:// verwenden (Session-Cookies sind Secure). Bei TLS_MODE=off die öffentliche https-URL des vorgelagerten Proxys angeben."
  fi
  set_cfg IPAM_DOMAIN "$IPAM_DOMAIN"
  set_cfg TLS_MODE "$IPAM_TLS_MODE"
  set_cfg BASE_URL "$IPAM_BASE_URL"
}

collect_channel() {
  ask IPAM_CHANNEL "Update-Kanal (stable oder beta)" "${ENVF[UPDATE_CHANNEL]:-stable}" '^(stable|beta)$' "Erlaubt: stable, beta."
  set_cfg UPDATE_CHANNEL "$IPAM_CHANNEL"
  set_cfg UPDATE_MANIFEST_BASE_URL "${IPAM_MANIFEST_BASE_URL:-${ENVF[UPDATE_MANIFEST_BASE_URL]:-$DEFAULT_MANIFEST_BASE_URL}}"
}

collect_smtp() {
  step "E-Mail-Versand (SMTP)"
  local want=n
  if [[ -n ${IPAM_SMTP_HOST:-} || -n ${ENVF[SMTP_HOST]-} ]]; then want=j; fi
  if [[ -z ${IPAM_SMTP_HOST:-} ]]; then
    if is_interactive; then
      ask_yes_no "SMTP-Server für Einladungen und Passwort-Reset einrichten? Ohne SMTP werden die Links im Browser angezeigt." "$want" ||
        {
          info "SMTP wird nicht eingerichtet."
          set_cfg SMTP_HOST ""
          set_cfg SMTP_PORT "${ENVF[SMTP_PORT]:-587}"
          set_cfg SMTP_USER ""
          set_cfg SMTP_FROM ""
          set_cfg SMTP_SECURITY "${ENVF[SMTP_SECURITY]:-starttls}"
          return 0
        }
    elif [[ $want != j ]]; then
      set_cfg SMTP_HOST ""
      set_cfg SMTP_PORT "${ENVF[SMTP_PORT]:-587}"
      set_cfg SMTP_USER ""
      set_cfg SMTP_FROM ""
      set_cfg SMTP_SECURITY "${ENVF[SMTP_SECURITY]:-starttls}"
      return 0
    fi
  fi
  ask IPAM_SMTP_HOST "SMTP-Server (Hostname)" "${ENVF[SMTP_HOST]-}" '^[A-Za-z0-9._-]+$' "Erwartet einen Hostnamen."
  ask IPAM_SMTP_SECURITY "Verschlüsselung (none, starttls, tls)" "${ENVF[SMTP_SECURITY]:-starttls}" '^(none|starttls|tls)$' "Erlaubt: none, starttls, tls."
  local default_port
  case $IPAM_SMTP_SECURITY in
    tls) default_port=465 ;;
    starttls) default_port=587 ;;
    *) default_port=25 ;;
  esac
  ask IPAM_SMTP_PORT "SMTP-Port" "${ENVF[SMTP_PORT]:-$default_port}" "$RE_PORT" "Erwartet eine Portnummer."
  ask_optional IPAM_SMTP_USER "SMTP-Benutzer" "${ENVF[SMTP_USER]-}"
  if [[ -n $IPAM_SMTP_USER ]]; then
    if [[ -n ${IPAM_SMTP_PASSWORD_FILE:-} ]]; then
      secret_from_file smtp_password "$IPAM_SMTP_PASSWORD_FILE"
    elif is_interactive; then
      local pw
      pw=$(read_secret_prompt "SMTP-Passwort (leer = unverändert)")
      if [[ -n $pw ]]; then
        local file
        file="$(tmp_dir)/smtp_password"
        (umask 077 && printf '%s' "$pw" >"$file")
        SECRET_SRC[smtp_password]=$file
      fi
    fi
  fi
  ask IPAM_SMTP_FROM "Absender" "${ENVF[SMTP_FROM]:-Zorma IPAM <ipam@${IPAM_DOMAIN%%:*}>}"
  set_cfg SMTP_HOST "$IPAM_SMTP_HOST"
  # shellcheck disable=SC2153 # IPAM_SMTP_PORT wird oben über ask gesetzt
  set_cfg SMTP_PORT "$IPAM_SMTP_PORT"
  set_cfg SMTP_USER "$IPAM_SMTP_USER"
  set_cfg SMTP_FROM "$IPAM_SMTP_FROM"
  set_cfg SMTP_SECURITY "$IPAM_SMTP_SECURITY"
}

collect_entra() {
  step "Microsoft Entra ID (M365) – optional"
  info "Lokale Konten funktionieren immer. Entra lässt sich auch später unter /admin/auth einrichten."
  local want=n
  [[ -n ${IPAM_ENTRA_TENANT_ID:-} || -n ${ENVF[ENTRA_TENANT_ID]-} ]] && want=j
  if [[ -z ${IPAM_ENTRA_TENANT_ID:-} ]]; then
    if is_interactive && ! ask_yes_no "Entra ID jetzt einrichten?" "$want"; then
      info "Entra wird übersprungen."
      set_cfg ENTRA_TENANT_ID ""
      set_cfg ENTRA_CLIENT_ID ""
      return 0
    fi
    if ! is_interactive && [[ $want != j ]]; then
      set_cfg ENTRA_TENANT_ID ""
      set_cfg ENTRA_CLIENT_ID ""
      return 0
    fi
  fi
  info "Redirect-URI für die App-Registrierung in Entra: ${IPAM_BASE_URL}/api/auth/entra/callback"
  ask IPAM_ENTRA_TENANT_ID "Verzeichnis-ID (Tenant-ID)" "${ENVF[ENTRA_TENANT_ID]-}" "$RE_GUID" "Erwartet eine GUID."
  ask IPAM_ENTRA_CLIENT_ID "Anwendungs-ID (Client-ID)" "${ENVF[ENTRA_CLIENT_ID]-}" "$RE_GUID" "Erwartet eine GUID."
  if [[ -n ${IPAM_ENTRA_CLIENT_SECRET_FILE:-} ]]; then
    secret_from_file entra_client_secret "$IPAM_ENTRA_CLIENT_SECRET_FILE"
  elif is_interactive; then
    local pw file
    pw=$(read_secret_prompt "Client-Secret (leer = unverändert)")
    if [[ -n $pw ]]; then
      file="$(tmp_dir)/entra_client_secret"
      (umask 077 && printf '%s' "$pw" >"$file")
      SECRET_SRC[entra_client_secret]=$file
    fi
  fi
  local have_secret=false stored
  stored="$(secret_dir)/entra_client_secret"
  if [[ -v SECRET_SRC[entra_client_secret] ]]; then
    have_secret=true
  elif [[ -f $stored && -n $(tr -d '[:space:]' <"$stored") ]]; then
    have_secret=true
  fi
  $have_secret || die "$EX_USAGE" "Für Entra fehlt das Client-Secret (IPAM_ENTRA_CLIENT_SECRET_FILE)."
  set_cfg ENTRA_TENANT_ID "$IPAM_ENTRA_TENANT_ID"
  set_cfg ENTRA_CLIENT_ID "$IPAM_ENTRA_CLIENT_ID"
}

collect_backup() {
  step "Backups"
  ask IPAM_BACKUP_CRON "Zeitplan (Cron, UTC)" "${ENVF[BACKUP_CRON]:-0 2 * * *}" "$RE_CRON" "Erwartet fünf Cron-Felder."
  ask IPAM_BACKUP_RETENTION_DAILY "Tägliche Backups aufbewahren" "${ENVF[BACKUP_RETENTION_DAILY]:-14}" "$RE_INT" "Erwartet eine Zahl."
  ask IPAM_BACKUP_RETENTION_WEEKLY "Wöchentliche Backups aufbewahren" "${ENVF[BACKUP_RETENTION_WEEKLY]:-8}" "$RE_INT" "Erwartet eine Zahl."
  ask_optional IPAM_BACKUP_AGE_RECIPIENTS "age-Empfänger für verschlüsselte Backups (Komma-getrennt)" "${ENVF[BACKUP_AGE_RECIPIENTS]-}"
  set_cfg BACKUP_CRON "$IPAM_BACKUP_CRON"
  set_cfg BACKUP_RETENTION_DAILY "$IPAM_BACKUP_RETENTION_DAILY"
  set_cfg BACKUP_RETENTION_WEEKLY "$IPAM_BACKUP_RETENTION_WEEKLY"
  set_cfg BACKUP_AGE_RECIPIENTS "$IPAM_BACKUP_AGE_RECIPIENTS"
}

collect_admin() {
  step "Erster Administrator (lokales Konto)"
  ask IPAM_ADMIN_EMAIL "E-Mail-Adresse des Administrators" "" "$RE_EMAIL" "Ungültige E-Mail-Adresse."
  ask IPAM_ADMIN_NAME "Name des Administrators" "Administrator"
  if [[ -n ${IPAM_ADMIN_PASSWORD_FILE:-} ]]; then
    [[ -r $IPAM_ADMIN_PASSWORD_FILE ]] || die "$EX_USAGE" "IPAM_ADMIN_PASSWORD_FILE nicht lesbar: $IPAM_ADMIN_PASSWORD_FILE"
  fi
}

# collect_settings [admin]: erfasst alle Einstellungen in CFG/SECRET_SRC.
collect_settings() {
  CFG=()
  SECRET_SRC=()
  collect_domain_tls
  collect_channel
  collect_smtp
  collect_entra
  collect_backup
  set_cfg IPAM_HOME "$IPAM_HOME"
  set_cfg TRUST_PROXY_HOPS "${ENVF[TRUST_PROXY_HOPS]:-1}"
  set_cfg LOG_LEVEL "${ENVF[LOG_LEVEL]:-info}"
  set_cfg UPDATE_CHECK_ENABLED "${ENVF[UPDATE_CHECK_ENABLED]:-true}"
  set_cfg AUDIT_RETENTION_DAYS "${ENVF[AUDIT_RETENTION_DAYS]:-0}"
  set_cfg APP_REPLICAS "${ENVF[APP_REPLICAS]:-1}"
  set_cfg IPAM_SECRETS_VERSION "${ENVF[IPAM_SECRETS_VERSION]:-v1}"
  # Swarm-Secret, das ipamctl in Jobs einbindet (updater/README.md); folgt der Secret-Version.
  set_cfg IPAM_SECRET_DB_MIGRATE "ipam_db_migrate_password_${CFG[IPAM_SECRETS_VERSION]}"
  # Frühere Fassungen trugen Host-Pfade ein, die ipamctl als Secret-Dateien missverstehen würde.
  unset 'ENVF[DB_ROOT_PASSWORD_FILE]' 'ENVF[DB_MIGRATE_PASSWORD_FILE]' 'ENVF[UPDATER_TOKEN_FILE]'
}

# --- Secrets ------------------------------------------------------------------------------------
readonly GENERATED_SECRETS=(db_root_password db_app_password db_migrate_password app_secret_key app_encryption_key updater_token)
readonly OPTIONAL_SECRETS=(smtp_password entra_client_secret tls_cert tls_key)

# write_secret_file <name> <quelle|""> : legt/ändert config/secrets/<name> (0600).
write_secret_file() {
  local name=$1 source=$2 target
  target="$(secret_dir)/$name"
  if $DRY_RUN; then
    plan "Secret-Datei $target ${source:+aus $source }schreiben"
    return 0
  fi
  install -d -m 0700 "$(secret_dir)"
  if [[ -n $source ]]; then
    (umask 077 && cp -f "$source" "$target.new")
    mv -f "$target.new" "$target"
  fi
  chmod 0600 "$target"
}

ensure_secret_files() {
  step "Secrets vorbereiten"
  local name target
  $DRY_RUN || install -d -m 0700 "$(secret_dir)"
  for name in "${GENERATED_SECRETS[@]}"; do
    target="$(secret_dir)/$name"
    [[ -s $target ]] && continue
    if $DRY_RUN; then
      plan "Secret $name erzeugen"
      continue
    fi
    case $name in
      app_secret_key | app_encryption_key) (umask 077 && random_b64 48 >"$target") ;;
      *) (umask 077 && random_hex 24 >"$target") ;;
    esac
    chmod 0600 "$target"
  done
  for name in "${OPTIONAL_SECRETS[@]}"; do
    target="$(secret_dir)/$name"
    if [[ -v SECRET_SRC[$name] ]]; then
      write_secret_file "$name" "${SECRET_SRC[$name]}"
    elif [[ ! -f $target ]]; then
      # Docker verbietet leere Secrets: ein Zeilenumbruch gilt als „nicht gesetzt“.
      if $DRY_RUN; then
        plan "leeres Platzhalter-Secret $name"
      else
        (umask 077 && printf '\n' >"$target")
        chmod 0600 "$target"
      fi
    fi
  done
  ok "config/secrets (0600)"
}

secrets_version() { printf '%s' "${ENVF[IPAM_SECRETS_VERSION]:-v1}"; }

# ensure_docker_secrets <version>: legt fehlende Docker Secrets aus den Dateien an (idempotent).
ensure_docker_secrets() {
  local version=$1 name docker_name hash
  for name in "${GENERATED_SECRETS[@]}" "${OPTIONAL_SECRETS[@]}"; do
    docker_name="ipam_${name}_${version}"
    if docker secret inspect "$docker_name" >/dev/null 2>&1; then
      continue
    fi
    if $DRY_RUN; then
      plan "docker secret create $docker_name"
      continue
    fi
    hash=$(sha256_of "$(secret_dir)/$name")
    docker secret create --label "ipam.sha256=$hash" "$docker_name" "$(secret_dir)/$name" >/dev/null
  done
}

# secret_changed <name> <version>: weicht die Datei vom Docker Secret ab?
secret_changed() {
  local name=$1 version=$2 hash current
  hash=$(sha256_of "$(secret_dir)/$name")
  current=$(docker secret inspect --format '{{index .Spec.Labels "ipam.sha256"}}' "ipam_${name}_${version}" 2>/dev/null || true)
  [[ $current != "$hash" ]]
}

# --- Manifest und Signatur ------------------------------------------------------------------------
manifest_base_url() {
  printf '%s' "${CFG[UPDATE_MANIFEST_BASE_URL]:-${ENVF[UPDATE_MANIFEST_BASE_URL]:-${IPAM_MANIFEST_BASE_URL:-$DEFAULT_MANIFEST_BASE_URL}}}"
}

fetch() {
  local url=$1 out=$2
  if [[ $url != https://* && ${IPAM_ALLOW_INSECURE_URLS:-} != 1 ]]; then
    die "$EX_MANIFEST" "Nur https-URLs sind erlaubt: $url"
  fi
  curl -fsSL --proto '=https,http' --retry 3 --connect-timeout 10 --max-time 120 -o "$out" "$url" ||
    die "$EX_ERROR" "Download fehlgeschlagen: $url"
}

# fetch_channel_index <kanal> <ziel>
fetch_channel_index() {
  local channel=$1 out=$2 url
  url="$(manifest_base_url)"
  url="${url%/}/channels/${channel}.json"
  fetch "$url" "$out"
  jq -e --arg c "$channel" '.schema == 1 and .channel == $c and (.releases | type == "array") and (.latest | type == "string")' "$out" >/dev/null ||
    die "$EX_MANIFEST" "Ungültiger Kanal-Index von $url"
}

# Ed25519-Rohschlüssel (Base64) → DER-SPKI-Datei
write_spki() {
  local b64=$1 out=$2
  { printf '\x30\x2a\x30\x05\x06\x03\x2b\x65\x70\x03\x21\x00'; printf '%s' "$b64" | base64 -d; } >"$out"
  [[ $(wc -c <"$out") -eq 44 ]]
}

trusted_keys() {
  if [[ -n ${IPAM_TRUSTED_KEYS_FILE:-} ]]; then
    warn "Vertrauenswürdige Schlüssel kommen aus IPAM_TRUSTED_KEYS_FILE – nur für eigene Test-Releases verwenden."
    if [[ $IPAM_TRUSTED_KEYS_FILE == *.json ]]; then
      # Format von updater/keys/trusted-keys.json: {"keys":[{"id":…,"key":…}]}
      jq -r '.keys[] | "\(.id):\(.key)"' "$IPAM_TRUSTED_KEYS_FILE"
    else
      grep -v '^[[:space:]]*\(#\|$\)' "$IPAM_TRUSTED_KEYS_FILE"
    fi
    return 0
  fi
  printf '%s\n' "${EMBEDDED_KEYS[@]}"
}

openssl_major() {
  has openssl || return 1
  local v
  v=$(openssl version 2>/dev/null | awk '{print $2}')
  [[ $v =~ ^([0-9]+)\. ]] || return 1
  printf '%s' "${BASH_REMATCH[1]}"
}

# ed25519_verify <spki-der> <manifest> <signatur-binär>
ed25519_verify() {
  local spki=$1 manifest=$2 sig=$3 major
  major=$(openssl_major || printf 0)
  if ((major >= 3)); then
    openssl pkeyutl -verify -pubin -inkey "$spki" -keyform DER -rawin -in "$manifest" -sigfile "$sig" >/dev/null 2>&1
  else
    # Gepinnter Bootstrap-Container mit OpenSSL ≥ 3 (Docker ist zu diesem Zeitpunkt vorhanden).
    local dir
    dir=$(dirname "$manifest")
    docker run --rm --network none -v "$dir:/in:ro" -v "$(dirname "$spki"):/key:ro" -v "$(dirname "$sig"):/sig:ro" \
      "$BOOTSTRAP_IMAGE" pkeyutl -verify -pubin -inkey "/key/$(basename "$spki")" -keyform DER -rawin \
      -in "/in/$(basename "$manifest")" -sigfile "/sig/$(basename "$sig")" >/dev/null 2>&1
  fi
}

# verify_manifest <release.json> <release.json.sig>: Signatur über die exakten Bytes.
verify_manifest() {
  local manifest=$1 signature=$2 work sig_bin line id key spki verified=1 usable=0
  [[ -s $manifest && -s $signature ]] || die "$EX_MANIFEST" "Manifest oder Signatur fehlt."
  work=$(tmp_dir)
  sig_bin="$work/sig.bin"
  base64 -d "$signature" >"$sig_bin" 2>/dev/null || die "$EX_MANIFEST" "Signatur ist kein gültiges Base64."
  [[ $(wc -c <"$sig_bin") -eq 64 ]] || die "$EX_MANIFEST" "Signatur hat nicht die Länge einer Ed25519-Signatur."
  while IFS= read -r line; do
    id=${line%%:*}
    key=${line#*:}
    [[ $id == PLACEHOLDER-* ]] && continue
    spki="$work/key-$id.der"
    write_spki "$key" "$spki" || {
      warn "Schlüssel $id ist ungültig und wird übersprungen."
      continue
    }
    usable=$((usable + 1))
    if ed25519_verify "$spki" "$manifest" "$sig_bin"; then
      verified=0
      ok "Signatur gültig (Schlüssel $id)"
      break
    fi
  done < <(trusted_keys)
  if ((usable == 0)); then
    die "$EX_MANIFEST" "In setup.sh ist kein Release-Schlüssel eingebettet. Laden Sie setup.sh aus einem Release herunter."
  fi
  ((verified == 0)) || die "$EX_MANIFEST" "Die Signatur des Manifests ist ungültig – es wird nichts ausgeführt."
}

# check_manifest <release.json> <kanal>: Schema-Grundprüfung nach der Signaturprüfung.
check_manifest() {
  local manifest=$1 channel=$2 ref service
  jq -e '.schema == 1 and (.version | type == "string") and (.images | type == "object")' "$manifest" >/dev/null ||
    die "$EX_MANIFEST" "Manifest hat ein unbekanntes Format."
  local version
  version=$(jq -r '.version' "$manifest")
  valid_version "$version" || die "$EX_MANIFEST" "Ungültige Version im Manifest: $version"
  for service in app updater proxy mariadb; do
    ref=$(jq -r --arg s "$service" '.images[$s] // empty' "$manifest")
    [[ $ref =~ ^[a-z0-9][a-z0-9./-]*[a-z0-9]@sha256:[a-f0-9]{64}$ ]] ||
      die "$EX_MANIFEST" "Image $service ist nicht per Digest gepinnt."
    case ${ref%@*} in
      ghcr.io/getzorma/ipam-* | docker.io/library/caddy | docker.io/library/mariadb) ;;
      *) die "$EX_MANIFEST" "Image $service stammt aus einer nicht erlaubten Registry: ${ref%@*}" ;;
    esac
  done
  local manifest_channel
  manifest_channel=$(jq -r '.channel' "$manifest")
  if [[ $channel == stable && $manifest_channel != stable ]]; then
    die "$EX_MANIFEST" "Ein stable-Kanal darf keine Beta-Version installieren."
  fi
}

# stage_release <version> <kanal>: lädt Manifest + Signatur nach <ziel> und verifiziert sie.
# Quellen: --manifest/--signature bzw. IPAM_MANIFEST_FILE/IPAM_SIGNATURE_FILE, sonst Kanal-Index.
stage_release() {
  local version=$1 channel=$2 dest=$3 index url_m url_s
  local file_m=${OPT_MANIFEST:-${IPAM_MANIFEST_FILE:-}} file_s=${OPT_SIGNATURE:-${IPAM_SIGNATURE_FILE:-}}
  mkdir -p "$dest"
  if [[ -n $file_m || -n $file_s ]]; then
    [[ -n $file_m && -n $file_s ]] || die "$EX_USAGE" "--manifest und --signature gehören zusammen."
    cp -f "$file_m" "$dest/release.json"
    cp -f "$file_s" "$dest/release.json.sig"
  else
    index="$(tmp_dir)/index.json"
    fetch_channel_index "$channel" "$index"
    url_m=$(jq -r --arg v "$version" '.releases[] | select(.version == $v) | .manifestUrl' "$index")
    url_s=$(jq -r --arg v "$version" '.releases[] | select(.version == $v) | .signatureUrl' "$index")
    [[ -n $url_m && -n $url_s ]] || die "$EX_ERROR" "Version $version steht nicht im Kanal $channel."
    fetch "$url_m" "$dest/release.json"
    fetch "$url_s" "$dest/release.json.sig"
  fi
  verify_manifest "$dest/release.json" "$dest/release.json.sig"
  check_manifest "$dest/release.json" "$channel"
  if [[ -n $version ]]; then
    [[ $(jq -r '.version' "$dest/release.json") == "$version" ]] ||
      die "$EX_MANIFEST" "Das Manifest enthält eine andere Version als angefordert ($version)."
  fi
}

# --- ipamctl ------------------------------------------------------------------------------------
ipamctl_run() {
  local image=$1
  shift
  local args=(run --rm --name "ipam-setup-ctl-$$" -e "IPAM_HOME=$IPAM_HOME"
    -v /var/run/docker.sock:/var/run/docker.sock -v "$IPAM_HOME:$IPAM_HOME")
  # Zusätzliche Bind-Mounts (z. B. age-Schlüssel für restore), jeweils gleicher Pfad im Container.
  local extra
  for extra in ${CTL_MOUNTS[@]+"${CTL_MOUNTS[@]}"}; do
    args+=(-v "$extra:$extra:ro")
  done
  [[ -t 1 ]] && args+=(-t)
  args+=("$image" "$@")
  docker "${args[@]}"
}

# run_ipamctl <image> <befehl> [args…]: ergänzt allgemeine Optionen, meldet den Exit-Code.
run_ipamctl() {
  local image=$1 command=$2
  shift 2
  local extra=(--ipam-home "$IPAM_HOME" --yes)
  $DRY_RUN && extra+=(--dry-run)
  $OPT_JSON && extra+=(--json)
  local rc=0
  ipamctl_run "$image" "$command" "$@" "${extra[@]}" || rc=$?
  report_ipamctl_exit "$command" "$rc"
  return "$rc"
}

report_ipamctl_exit() {
  case $2 in
    0) ;;
    2) err "ipamctl $1: falscher Aufruf oder Konfiguration." ;;
    3) err "ipamctl $1: Preflight fehlgeschlagen – nichts wurde verändert." ;;
    4) err "ipamctl $1: Manifest abgelehnt – nichts wurde verändert." ;;
    5) err "ipamctl $1: Es läuft bereits ein anderer Job (state/job.lock)." ;;
    6) err "ipamctl $1 fehlgeschlagen. Das automatische Rollback war erfolgreich; die Vorversion läuft." ;;
    7) err "ipamctl $1 fehlgeschlagen UND das Rollback ebenfalls. Manuelles Eingreifen nötig – Journal: $IPAM_HOME/state/jobs/" ;;
    8) info "Nichts zu tun." ;;
    *) err "ipamctl $1 endete mit Exit-Code $2 (Journal: $IPAM_HOME/state/jobs/)." ;;
  esac
}

installed_image() {
  jq -r --arg s "$1" '.images[$s]' "$(current_json)"
}

# --- Jobs im Swarm (für create-admin) -------------------------------------------------------------
# run_job <name> <image> <netz> <docker-service-optionen…> -- <befehl…>
# Gibt die Logausgabe auf stdout aus; Rückgabe 0 = Job erfolgreich.
run_job() {
  local name=$1 image=$2 network=$3
  shift 3
  local opts=()
  while [[ $# -gt 0 && $1 != -- ]]; do
    opts+=("$1")
    shift
  done
  shift || true
  local rc=0 state="" waited=0 logs
  docker service create --detach --name "$name" --mode replicated-job --restart-condition none \
    --network "$network" "${opts[@]}" "$image" "$@" >/dev/null || return 1
  while ((waited < 180)); do
    state=$(docker service ps "$name" --format '{{.CurrentState}}' 2>/dev/null | head -n 1 || true)
    case $state in
      Complete*) break ;;
      Failed* | Rejected*)
        rc=1
        break
        ;;
    esac
    sleep 1
    waited=$((waited + 1))
  done
  [[ $state == Complete* ]] || rc=1
  logs=$(docker service logs --raw "$name" 2>&1 || true)
  docker service rm "$name" >/dev/null 2>&1 || true
  printf '%s\n' "$logs"
  return "$rc"
}

# create_admin <email> <name> [passwortdatei]: führt scripts/create-admin.mjs als Job aus.
create_admin() {
  local email=$1 name=$2 pwfile=${3:-} version job out rc=0 secret_name="" base_url app_image
  version=$(secrets_version)
  app_image=$(installed_image app)
  base_url=${ENVF[BASE_URL]-}
  job="ipam-setup-admin-$(random_hex 3)"
  local opts=(
    --user "$APP_UID:$APP_UID"
    --env NODE_ENV=production --env "BASE_URL=$base_url"
    --env DB_HOST=mariadb --env DB_PORT=3306 --env "DB_NAME=${ENVF[DB_NAME]:-ipam}" --env DB_USER=ipam_app
    --env DB_PASSWORD_FILE=/run/secrets/db_app_password
    --env APP_SECRET_KEY_FILE=/run/secrets/app_secret_key
    --env APP_ENCRYPTION_KEY_FILE=/run/secrets/app_encryption_key
    --secret "source=ipam_db_app_password_${version},target=db_app_password,uid=$APP_UID,gid=$APP_UID,mode=0400"
    --secret "source=ipam_app_secret_key_${version},target=app_secret_key,uid=$APP_UID,gid=$APP_UID,mode=0400"
    --secret "source=ipam_app_encryption_key_${version},target=app_encryption_key,uid=$APP_UID,gid=$APP_UID,mode=0400"
  )
  local cmd=(node scripts/create-admin.mjs --email "$email" --name "$name" --json)
  if [[ -n $pwfile ]]; then
    secret_name="ipam_tmp_admin_pw_$(random_hex 3)"
    docker secret create "$secret_name" "$pwfile" >/dev/null
    opts+=(--secret "source=$secret_name,target=admin_password,uid=$APP_UID,gid=$APP_UID,mode=0400")
    cmd+=(--password-file /run/secrets/admin_password)
  fi
  out=$(run_job "$job" "$app_image" "${STACK_NAME}_db_net" "${opts[@]}" -- "${cmd[@]}") || rc=$?
  [[ -n $secret_name ]] && docker secret rm "$secret_name" >/dev/null 2>&1
  if ((rc != 0)); then
    err "create-admin.mjs ist fehlgeschlagen:"
    # Letzte Zeilen ohne mögliche Links/Secrets ausgeben.
    printf '%s\n' "$out" | tail -n 5 | sed -E 's#(https?://[^ ]*/invite/)[^ "]+#\1<verborgen>#g' >&2
    return 1
  fi
  local json link
  json=$(printf '%s\n' "$out" | grep -E '^\{.*\}$' | tail -n 1 || true)
  if ! jq -e '.ok == true' <<<"$json" >/dev/null 2>&1; then
    err "create-admin.mjs lieferte keine gültige Antwort."
    return 1
  fi
  link=$(jq -r '.inviteLink // empty' <<<"$json")
  if [[ -n $link ]]; then
    printf '\n%sEinmal-Link zum Setzen des Passworts (7 Tage gültig, nur einmal verwendbar):%s\n  %s\n\n' "$C_BLD" "$C_OFF" "$link"
  else
    ok "Administrator $email angelegt (Passwort aus Datei)."
  fi
}

# --- Deploy ohne ipamctl (config) ----------------------------------------------------------------
# bundle_dir <version>: Bundle (stack.yml, caddy/, mariadb/) – aus dem installierten Updater-Image.
bundle_dir() {
  local version dir image cid
  version=$(jq -r '.version' "$(current_json)")
  dir="$(state_dir)/releases/$version/bundle"
  if [[ ! -f $dir/stack.yml || ! -f $dir/caddy/Caddyfile ]]; then
    image=$(installed_image updater)
    $DRY_RUN && {
      plan "Bundle aus $image nach $dir kopieren"
      printf '%s' "$dir"
      return 0
    }
    mkdir -p "$dir"
    cid=$(docker create "$image")
    docker cp "$cid:/bundle/." "$dir/" >/dev/null || {
      docker rm "$cid" >/dev/null 2>&1
      die "$EX_ERROR" "Bundle konnte nicht aus $image kopiert werden."
    }
    docker rm "$cid" >/dev/null
  fi
  printf '%s' "$dir"
}

# redeploy_current: wendet ipam.env auf den installierten Release an (docker stack deploy).
redeploy_current() {
  local dir version key
  version=$(jq -r '.version' "$(current_json)")
  dir=$(bundle_dir)
  step "Stack mit neuer Konfiguration bereitstellen"
  if $DRY_RUN; then
    plan "docker stack deploy -c $dir/stack.yml $STACK_NAME (Version $version)"
    return 0
  fi
  (
    for key in "${!ENVF[@]}"; do
      export "$key=${ENVF[$key]}"
    done
    export IPAM_VERSION=$version
    IPAM_IMAGE_APP=$(installed_image app)
    IPAM_IMAGE_UPDATER=$(installed_image updater)
    IPAM_IMAGE_PROXY=$(installed_image proxy)
    IPAM_IMAGE_MARIADB=$(installed_image mariadb)
    export IPAM_IMAGE_APP IPAM_IMAGE_UPDATER IPAM_IMAGE_PROXY IPAM_IMAGE_MARIADB IPAM_HOME
    # Die Docker-Configs (Caddyfile, MariaDB) liest die CLI aus dem Bundle der installierten Version.
    export IPAM_BUNDLE_DIR=$dir
    cd "$dir"
    docker stack deploy --detach=true -c stack.yml "$STACK_NAME" >/dev/null
  ) || die "$EX_ERROR" "docker stack deploy ist fehlgeschlagen."
  wait_converged 300 || warn "Nicht alle Dienste sind rechtzeitig gestartet – prüfen mit: setup.sh status"
}

# wait_converged <sekunden>
wait_converged() {
  local limit=$1 waited=0 line replicas bad
  while ((waited < limit)); do
    bad=0
    while IFS= read -r line; do
      [[ -n $line ]] || continue
      replicas=${line#* }
      if [[ $replicas =~ ^([0-9]+)/([0-9]+)([[:space:]]\(([0-9]+)/([0-9]+)[[:space:]]completed\))?$ ]]; then
        if [[ -n ${BASH_REMATCH[3]} ]]; then
          [[ ${BASH_REMATCH[4]} == "${BASH_REMATCH[5]}" ]] || bad=1
        else
          [[ ${BASH_REMATCH[1]} == "${BASH_REMATCH[2]}" ]] || bad=1
        fi
      else
        bad=1
      fi
    done < <(docker stack services "$STACK_NAME" --format '{{.Name}} {{.Replicas}}' 2>/dev/null)
    ((bad == 0)) && return 0
    sleep 3
    waited=$((waited + 3))
  done
  return 1
}

app_ready_json() {
  local cid
  cid=$(docker ps -q --filter "name=${STACK_NAME}_app" | head -n 1)
  [[ -n $cid ]] || return 1
  docker exec "$cid" node -e 'fetch("http://127.0.0.1:"+(process.env.PORT||3000)+"/api/health/ready").then(r=>r.text()).then(t=>{console.log(t)}).catch(()=>process.exit(1))' 2>/dev/null
}

# --- Befehle --------------------------------------------------------------------------------------
lock_home() {
  $DRY_RUN && return 0
  [[ -d $IPAM_HOME ]] || return 0
  has flock || return 0
  mkdir -p "$(state_dir)"
  exec 9>"$(state_dir)/setup.lock"
  flock -n 9 || die "$EX_BUSY" "Ein anderer setup.sh-Lauf ist aktiv."
}

install_self() {
  local self=${BASH_SOURCE[0]:-}
  [[ -f $self ]] || return 0
  local target="$IPAM_HOME/setup.sh"
  [[ $(readlink -f "$self") == "$(readlink -f "$target" 2>/dev/null || true)" ]] && return 0
  if $DRY_RUN; then
    plan "setup.sh nach $target kopieren"
    return 0
  fi
  install -m 0755 "$self" "$target"
}

print_summary() {
  cat >&2 <<EOF

${C_BLD}Zorma IPAM ist installiert.${C_OFF}
  URL:             ${ENVF[BASE_URL]}
  Konfiguration:   $(env_file)
  Secrets:         $(secret_dir)  (Rechte 0600)
  Backups:         $IPAM_HOME/backups  (Zeitplan ${ENVF[BACKUP_CRON]-} UTC)
  Hilfe:           $IPAM_HOME/setup.sh --help

${C_BLD}Wichtig:${C_OFF} Sichern Sie die Schlüssel getrennt von den Backups:
  $IPAM_HOME/setup.sh export-keys
Ohne app_encryption_key sind TOTP-, VPN- und Entra-Secrets nach einem Totalverlust nicht wiederherstellbar.
EOF
}

cmd_install() {
  require_root
  ensure_tools
  preflight
  lock_home
  env_load

  if is_installed; then
    warn "Es besteht bereits eine Installation (Version $(jq -r '.version' "$(current_json)"))."
    if is_interactive; then
      local choice
      printf 'Aktion: [c]onfig ändern, [u]pdate suchen, [q]uit [q]: ' >&2
      IFS= read -r choice || choice=q
      case ${choice,,} in
        c | config) cmd_config ;;
        u | update) cmd_update ;;
        *) info "Nichts geändert." ;;
      esac
      return 0
    fi
    info "Wende die angegebene Konfiguration an. Für Updates: setup.sh update"
    cmd_config
    return
  fi

  ensure_docker
  ensure_swarm
  collect_settings
  collect_admin
  step "Zusammenfassung"
  apply_cfg
  info "  Domain: $IPAM_DOMAIN · TLS: $IPAM_TLS_MODE · Kanal: $IPAM_CHANNEL · Admin: $IPAM_ADMIN_EMAIL"
  if is_interactive && ! $DRY_RUN; then
    confirm "Installation starten?" auto || die "$EX_ERROR" "Abgebrochen."
  fi

  mutate install -d -m 0755 "$IPAM_HOME" "$IPAM_HOME/config" "$IPAM_HOME/state" "$IPAM_HOME/backups"
  ensure_secret_files
  env_write
  install_self
  step "Docker Secrets anlegen"
  ensure_docker_secrets "$(secrets_version)"

  step "Release laden und Signatur prüfen"
  local channel=$IPAM_CHANNEL version dest index
  if [[ -n ${OPT_VERSION:-} ]]; then
    version=$OPT_VERSION
  elif [[ -n ${OPT_MANIFEST:-${IPAM_MANIFEST_FILE:-}} ]]; then
    version=""
  else
    index="$(tmp_dir)/index.json"
    fetch_channel_index "$channel" "$index"
    version=$(jq -r '.latest' "$index")
  fi
  dest="$(state_dir)/incoming/${version:-manifest}"
  [[ ! $DRY_RUN || -d $IPAM_HOME ]] || dest="$(tmp_dir)/incoming"
  stage_release "$version" "$channel" "$dest"
  version=$(jq -r '.version' "$dest/release.json")
  info "Version $version ($(jq -r '.channel' "$dest/release.json"))"

  step "ipamctl install"
  local rc=0
  if $DRY_RUN && { [[ ! -d $IPAM_HOME ]] || [[ $(docker info --format '{{.Swarm.LocalNodeState}}' 2>/dev/null || true) != active ]]; }; then
    plan "ipamctl install --manifest $dest/release.json --signature $dest/release.json.sig (Image $(jq -r '.images.updater' "$dest/release.json"))"
    return 0
  fi
  run_ipamctl "$(jq -r '.images.updater' "$dest/release.json")" install \
    --manifest "$dest/release.json" --signature "$dest/release.json.sig" || rc=$?
  ((rc == 0)) || exit "$rc"
  $DRY_RUN && return 0
  rm -rf "$(state_dir)/incoming"

  step "Administrator anlegen"
  env_load
  create_admin "$IPAM_ADMIN_EMAIL" "$IPAM_ADMIN_NAME" "${IPAM_ADMIN_PASSWORD_FILE:-}" ||
    warn "Der Administrator konnte nicht angelegt werden. Später nachholen: setup.sh reset-admin --email $IPAM_ADMIN_EMAIL"
  print_summary
}

cmd_update() {
  require_root
  ensure_tools
  require_installed
  lock_home
  env_load
  local cur_version cur_channel channel target index dest
  cur_version=$(jq -r '.version' "$(current_json)")
  cur_channel=$(jq -r '.channel' "$(current_json)")
  channel=${OPT_CHANNEL:-${ENVF[UPDATE_CHANNEL]:-$cur_channel}}
  [[ $channel =~ ^(stable|beta)$ ]] || die "$EX_USAGE" "Ungültiger Kanal: $channel"

  step "Verfügbare Versionen (Kanal $channel)"
  dest="$(state_dir)/incoming/next"
  if [[ -n ${OPT_MANIFEST:-${IPAM_MANIFEST_FILE:-}} ]]; then
    target=${OPT_VERSION:-}
    stage_release "$target" "$channel" "$dest"
    target=$(jq -r '.version' "$dest/release.json")
  else
    index="$(tmp_dir)/index.json"
    fetch_channel_index "$channel" "$index"
    target=${OPT_VERSION:-}
    if [[ -z $target ]]; then
      local newer=()
      mapfile -t newer < <(jq -r --arg cur "$cur_version" '
        def k: capture("^(?<a>[0-9]+)\\.(?<b>[0-9]+)\\.(?<c>[0-9]+)(?:-beta\\.(?<d>[0-9]+))?$")
          | [(.a|tonumber),(.b|tonumber),(.c|tonumber),((.d // "999999999")|tonumber)];
        [.releases[] | select((.version|k) > ($cur|k))] | sort_by(.version|k) | reverse | .[].version' "$index")
      if ((${#newer[@]} == 0)); then
        ok "Version $cur_version ist aktuell (Kanal $channel)."
        exit "$EX_NOOP"
      fi
      target=${newer[0]}
      if is_interactive && ((${#newer[@]} > 1)); then
        info "Neuere Versionen: ${newer[*]}"
        target=""
        ask target "Zielversion" "${newer[0]}" '^[0-9]+\.[0-9]+\.[0-9]+(-beta\.[0-9]+)?$' "Ungültige Version."
      fi
    fi
    valid_version "$target" || die "$EX_USAGE" "Ungültige Version: $target"
    local cmp
    cmp=$(version_cmp "$target" "$cur_version")
    if [[ $cmp == 0 ]]; then
      ok "Version $cur_version ist bereits installiert."
      exit "$EX_NOOP"
    fi
    [[ $cmp == 1 ]] || die "$EX_USAGE" "Downgrades werden nicht unterstützt (installiert: $cur_version). Siehe: setup.sh rollback / restore"
    # Versionspfad: Zwischenversionen, falls minUpgradeFrom die Direktaktualisierung ausschließt.
    local path
    path=$(plan_upgrade_path "$index" "$cur_version" "$target") ||
      die "$EX_MANIFEST" "Es gibt keinen Update-Pfad von $cur_version nach $target."
    if [[ $path != "$target" ]]; then
      warn "Direktes Update nach $target ist nicht möglich. Erforderliche Schritte nacheinander: ${path//$'\n'/ → }"
      target=$(head -n 1 <<<"$path")
      info "Als Nächstes: $target (danach setup.sh update erneut ausführen)."
    fi
    stage_release "$target" "$channel" "$dest"
  fi
  check_upgrade_rules "$dest/release.json" "$cur_version" "$cur_channel"

  local manifest="$dest/release.json"
  show_release_info "$manifest" "$cur_version"
  if [[ -n $OPT_CHANNEL && $OPT_CHANNEL != "${ENVF[UPDATE_CHANNEL]-}" ]]; then
    info "Der Update-Kanal wechselt von ${ENVF[UPDATE_CHANNEL]:-$cur_channel} zu $OPT_CHANNEL."
  fi
  if ! $DRY_RUN; then
    confirm "Update auf $target jetzt starten? Die App ist dabei kurz schreibgeschützt." auto || die "$EX_ERROR" "Abgebrochen."
  fi
  if [[ -n $OPT_CHANNEL && $OPT_CHANNEL != "${ENVF[UPDATE_CHANNEL]-}" ]]; then
    ENVF[UPDATE_CHANNEL]=$OPT_CHANNEL
    env_write
  fi
  local rc=0
  run_ipamctl "$(jq -r '.images.updater' "$manifest")" update \
    --manifest "$manifest" --signature "$dest/release.json.sig" || rc=$?
  if ((rc == 0)) && ! $DRY_RUN; then
    rm -rf "$(state_dir)/incoming"
    ok "Update auf $target abgeschlossen."
  fi
  exit "$rc"
}

# check_upgrade_rules <manifest> <aktuelle-version> <aktueller-kanal>: wie checkUpgrade() im Vertragspaket.
check_upgrade_rules() {
  local manifest=$1 current=$2 cur_channel=$3 target min channel
  target=$(jq -r '.version' "$manifest")
  min=$(jq -r '.minUpgradeFrom' "$manifest")
  channel=$(jq -r '.channel' "$manifest")
  if [[ $cur_channel == stable && $channel != stable ]]; then
    die "$EX_MANIFEST" "Kanal passt nicht: Eine stable-Installation nimmt keine Beta-Version."
  fi
  case $(version_cmp "$target" "$current") in
    0)
      ok "Version $current ist bereits installiert."
      exit "$EX_NOOP"
      ;;
    -1) die "$EX_MANIFEST" "Version $target ist älter als die installierte ($current)." ;;
  esac
  [[ $(version_cmp "$min" "$current") != 1 ]] ||
    die "$EX_MANIFEST" "Dieses Release erfordert mindestens Version $min (installiert: $current) – zuerst eine Zwischenversion installieren."
}

# plan_upgrade_path <index> <von> <nach>: Zwischenversionen (eine pro Zeile), die letzte ist <nach>.
plan_upgrade_path() {
  local index=$1 at=$2 target=$3 next result=""
  while [[ $(version_cmp "$at" "$target") == -1 ]]; do
    next=$(jq -r --arg at "$at" --arg t "$target" '
      def k: capture("^(?<a>[0-9]+)\\.(?<b>[0-9]+)\\.(?<c>[0-9]+)(?:-beta\\.(?<d>[0-9]+))?$")
        | [(.a|tonumber),(.b|tonumber),(.c|tonumber),((.d // "999999999")|tonumber)];
      [.releases[] | select((.version|k) > ($at|k) and (.version|k) <= ($t|k) and (.minUpgradeFrom|k) <= ($at|k))]
      | sort_by(.version|k) | last | .version // empty' "$index")
    [[ -n $next ]] || return 1
    result+="$next"$'\n'
    at=$next
  done
  [[ ${result%$'\n'} == *"$target" ]] || return 1
  printf '%s' "${result%$'\n'}"
}

show_release_info() {
  local manifest=$1 current=$2
  info ""
  info "${C_BLD}Version $(jq -r '.version' "$manifest")${C_OFF} (aktuell: $current), veröffentlicht $(jq -r '.publishedAt' "$manifest")"
  [[ $(jq -r '.securityFix' "$manifest") == true ]] && info "  ${C_YEL}Sicherheitsupdate${C_OFF}"
  if [[ $(jq -r '.db.contract' "$manifest") == true ]]; then
    info "  ${C_YEL}Nicht ohne Restore rückrollbar${C_OFF} (Contract-Migration): Ein Rollback stellt das Backup vor dem Update wieder her."
  fi
  info ""
  info "Änderungen:"
  jq -r '.changelog' "$manifest" | sed 's/^/  /' >&2
  info ""
}

cmd_status() {
  require_installed
  env_load
  local version channel
  version=$(jq -r '.version' "$(current_json)")
  channel=$(jq -r '.channel' "$(current_json)")
  info "${C_BLD}Zorma IPAM $version${C_OFF} (Kanal $channel, installiert $(jq -r '.installedAt' "$(current_json)"))"
  info "URL:             ${ENVF[BASE_URL]-unbekannt}"
  if [[ -f $(state_dir)/previous.json ]]; then
    info "Vorversion:      $(jq -r '.version' "$(state_dir)/previous.json")"
  fi
  local meta
  meta=$(find "$IPAM_HOME/backups" -maxdepth 1 -name '*.meta.json' -printf '%T@ %p\n' 2>/dev/null | sort -nr | head -n 1 | cut -d' ' -f2- || true)
  if [[ -n $meta ]]; then
    info "Letztes Backup:  $(jq -r '"\(.createdAt) (\(.kind), \(.file))"' "$meta")"
  else
    info "Letztes Backup:  keines"
  fi
  info ""
  docker stack services "$STACK_NAME" --format 'table {{.Name}}\t{{.Replicas}}\t{{.Image}}' 2>&1 || warn "Der Stack $STACK_NAME wurde nicht gefunden."
  local ready
  if ready=$(app_ready_json); then
    info ""
    info "Health: $(jq -r '"\(.status) · Schema \(.schemaVersion)/\(.expectedSchemaVersion) · Wartung: \(.maintenance)"' <<<"$ready" 2>/dev/null || printf '%s' "$ready")"
  else
    warn "App nicht erreichbar (kein laufender Container oder /api/health/ready antwortet nicht)."
  fi
  info ""
  if ! ipamctl_run "$(installed_image updater)" status --ipam-home "$IPAM_HOME" 2>&1; then
    warn "ipamctl status ist fehlgeschlagen (Updater-Image nicht verfügbar?)."
  fi
}

cmd_backup() {
  require_root
  require_installed
  lock_home
  run_ipamctl "$(installed_image updater)" backup --kind manual
}

cmd_rollback() {
  require_root
  require_installed
  lock_home
  local prev="unbekannt"
  [[ -f $(state_dir)/previous.json ]] && prev=$(jq -r '.version' "$(state_dir)/previous.json")
  info "Rollback von $(jq -r '.version' "$(current_json)") auf $prev."
  info "Bei Releases mit Contract-Migration wird das Backup vor dem Update wiederhergestellt (Änderungen seitdem gehen verloren)."
  $DRY_RUN || confirm "Rollback jetzt ausführen?" explicit || die "$EX_ERROR" "Abgebrochen."
  run_ipamctl "$(installed_image updater)" rollback
}

cmd_restore() {
  require_root
  require_installed
  lock_home
  local file=${POSITIONALS[0]-}
  [[ -n $file ]] || die "$EX_USAGE" "Aufruf: setup.sh restore <backup-datei>"
  [[ -f $file ]] || die "$EX_USAGE" "Backup nicht gefunden: $file"
  file=$(readlink -f "$file")
  local backups
  backups=$(readlink -f "$IPAM_HOME/backups")
  if [[ $file != "$backups"/* ]]; then
    info "Die Datei liegt außerhalb von $backups und wird dorthin kopiert."
    if ! $DRY_RUN; then
      cp -n "$file" "$backups/"
      local meta=${file%.sql.zst*}
      for ext in meta.json sha256; do
        [[ -f $meta.$ext ]] && cp -n "$meta.$ext" "$backups/"
      done
    fi
    file="$backups/$(basename "$file")"
  fi
  confirm_destructive "ACHTUNG: Die Datenbank wird durch den Stand der Datei ersetzt; alle Änderungen seitdem gehen verloren. Zuvor wird ein Sicherheits-Dump erstellt." restore
  local restore_args=("$file")
  if [[ -n $OPT_IDENTITY ]]; then
    [[ -f $OPT_IDENTITY ]] || die "$EX_USAGE" "age-Schlüssel nicht gefunden: $OPT_IDENTITY"
    OPT_IDENTITY=$(readlink -f "$OPT_IDENTITY")
    CTL_MOUNTS+=("$OPT_IDENTITY")
    restore_args+=(--identity "$OPT_IDENTITY")
  fi
  run_ipamctl "$(installed_image updater)" restore "${restore_args[@]}"
}

cmd_config() {
  require_root
  ensure_tools
  require_installed
  lock_home
  env_load
  local sub=${POSITIONALS[0]-}
  case $sub in
    show)
      local key
      for key in $(printf '%s\n' "${!ENVF[@]}" | sort); do
        printf '%s=%s\n' "$key" "${ENVF[$key]}"
      done
      return 0
      ;;
    set)
      config_set "${POSITIONALS[@]:1}"
      return
      ;;
    "" | edit) ;;
    *) die "$EX_USAGE" "Aufruf: setup.sh config [show | set SCHLÜSSEL=WERT… | edit]" ;;
  esac
  step "Konfiguration ändern (Enter übernimmt den aktuellen Wert)"
  collect_settings
  config_apply
}

readonly SETTABLE_KEYS=(
  BASE_URL TLS_MODE ACME_EMAIL UPDATE_CHANNEL UPDATE_CHECK_ENABLED
  SMTP_HOST SMTP_PORT SMTP_USER SMTP_FROM SMTP_SECURITY
  ENTRA_TENANT_ID ENTRA_CLIENT_ID
  BACKUP_CRON BACKUP_RETENTION_DAILY BACKUP_RETENTION_WEEKLY BACKUP_AGE_RECIPIENTS
  AUDIT_RETENTION_DAYS LOG_LEVEL TRUST_PROXY_HOPS APP_REPLICAS IPAM_HTTP_PORT IPAM_HTTPS_PORT
)

config_set() {
  (($# > 0)) || die "$EX_USAGE" "Aufruf: setup.sh config set SCHLÜSSEL=WERT [SCHLÜSSEL=WERT…]"
  local pair key value allowed ok
  CFG=()
  for pair in "$@"; do
    [[ $pair =~ ^([A-Z][A-Z0-9_]*)=(.*)$ ]] || die "$EX_USAGE" "Erwartet SCHLÜSSEL=WERT: $pair"
    key=${BASH_REMATCH[1]}
    value=${BASH_REMATCH[2]}
    ok=1
    for allowed in "${SETTABLE_KEYS[@]}"; do [[ $allowed == "$key" ]] && ok=0; done
    ((ok == 0)) || die "$EX_USAGE" "$key ist nicht über config set änderbar (erlaubt: ${SETTABLE_KEYS[*]})."
    case $key in
      TLS_MODE) [[ $value =~ ^(acme|custom|internal|off)$ ]] || die "$EX_USAGE" "TLS_MODE: acme, custom, internal oder off." ;;
      UPDATE_CHANNEL) [[ $value =~ ^(stable|beta)$ ]] || die "$EX_USAGE" "UPDATE_CHANNEL: stable oder beta." ;;
      SMTP_SECURITY) [[ $value =~ ^(none|starttls|tls)$ ]] || die "$EX_USAGE" "SMTP_SECURITY: none, starttls oder tls." ;;
      SMTP_PORT | IPAM_HTTP_PORT | IPAM_HTTPS_PORT) [[ $value =~ $RE_PORT ]] || die "$EX_USAGE" "SMTP_PORT: Portnummer erwartet." ;;
      BASE_URL) [[ $value =~ ^https://[^/[:space:]]+$ ]] || die "$EX_USAGE" "BASE_URL: https://host[:port] erwartet." ;;
      BACKUP_CRON) [[ $value =~ $RE_CRON ]] || die "$EX_USAGE" "BACKUP_CRON: fünf Cron-Felder erwartet." ;;
      BACKUP_RETENTION_* | AUDIT_RETENTION_DAYS | TRUST_PROXY_HOPS | APP_REPLICAS) [[ $value =~ $RE_INT ]] || die "$EX_USAGE" "$key: Zahl erwartet." ;;
      ENTRA_TENANT_ID | ENTRA_CLIENT_ID) [[ -z $value || $value =~ $RE_GUID ]] || die "$EX_USAGE" "$key: GUID erwartet." ;;
    esac
    set_cfg "$key" "$value"
  done
  config_apply
}

# config_apply: schreibt CFG/SECRET_SRC, rotiert geänderte Secrets und stellt den Stack neu bereit.
config_apply() {
  info "Änderungen:"
  apply_cfg
  # Bestandsinstallationen: Schlüssel nachziehen, die ipamctl erwartet.
  ENVF[IPAM_SECRET_DB_MIGRATE]=${ENVF[IPAM_SECRET_DB_MIGRATE]:-ipam_db_migrate_password_$(secrets_version)}
  unset 'ENVF[DB_ROOT_PASSWORD_FILE]' 'ENVF[DB_MIGRATE_PASSWORD_FILE]' 'ENVF[UPDATER_TOKEN_FILE]'
  local name changed=() version new_version
  version=$(secrets_version)
  for name in "${!SECRET_SRC[@]}"; do
    write_secret_file "$name" "${SECRET_SRC[$name]}"
    if $DRY_RUN || secret_changed "$name" "$version"; then
      changed+=("$name")
      info "  ~ Secret $name"
    fi
  done
  if $DRY_RUN; then
    env_write
    plan "Secrets rotieren (${changed[*]:-keine}) und Stack neu bereitstellen"
    return 0
  fi
  if ((${#changed[@]} > 0)); then
    new_version="v$((${version#v} + 1))"
    step "Secrets rotieren ($version → $new_version)"
    ensure_docker_secrets "$new_version"
    ENVF[IPAM_SECRETS_VERSION]=$new_version
    ENVF[IPAM_SECRET_DB_MIGRATE]="ipam_db_migrate_password_${new_version}"
  fi
  env_write
  redeploy_current
  if ((${#changed[@]} > 0)); then
    for name in "${GENERATED_SECRETS[@]}" "${OPTIONAL_SECRETS[@]}"; do
      docker secret rm "ipam_${name}_${version}" >/dev/null 2>&1 || true
    done
  fi
  ok "Konfiguration angewendet."
}

cmd_reset_admin() {
  require_root
  ensure_tools
  require_installed
  env_load
  local email=${OPT_EMAIL:-${IPAM_ADMIN_EMAIL:-}} name=${OPT_NAME:-${IPAM_ADMIN_NAME:-Administrator}}
  IPAM_ADMIN_EMAIL=$email
  ask IPAM_ADMIN_EMAIL "E-Mail-Adresse des lokalen Administrators" "" "$RE_EMAIL" "Ungültige E-Mail-Adresse."
  if $DRY_RUN; then
    plan "create-admin.mjs --email $IPAM_ADMIN_EMAIL (Einmal-Link bzw. IPAM_ADMIN_PASSWORD_FILE)"
    return 0
  fi
  create_admin "$IPAM_ADMIN_EMAIL" "$name" "${IPAM_ADMIN_PASSWORD_FILE:-}" || exit "$EX_ERROR"
}

cmd_export_keys() {
  require_root
  ensure_tools
  [[ -d $(secret_dir) ]] || die "$EX_ERROR" "Keine Secrets unter $(secret_dir) gefunden."
  local out=${OPT_OUTPUT:-"$PWD/ipam-keys-$(date -u +%Y%m%dT%H%M%SZ).enc"} pass_file="" plain
  [[ ! -e $out ]] || die "$EX_USAGE" "Ausgabedatei existiert bereits: $out"
  if [[ -n ${IPAM_EXPORT_PASSPHRASE_FILE:-} ]]; then
    pass_file=$IPAM_EXPORT_PASSPHRASE_FILE
    [[ -r $pass_file ]] || die "$EX_USAGE" "IPAM_EXPORT_PASSPHRASE_FILE nicht lesbar."
  else
    is_interactive || die "$EX_USAGE" "Passphrase fehlt: IPAM_EXPORT_PASSPHRASE_FILE setzen oder interaktiv ausführen."
    local p1 p2
    p1=$(read_secret_prompt "Passphrase für die Schlüssel-Datei")
    p2=$(read_secret_prompt "Passphrase wiederholen")
    [[ -n $p1 && $p1 == "$p2" ]] || die "$EX_USAGE" "Die Passphrasen stimmen nicht überein."
    pass_file="$(tmp_dir)/pass"
    (umask 077 && printf '%s' "$p1" >"$pass_file")
  fi
  [[ -s $pass_file ]] || die "$EX_USAGE" "Die Passphrase darf nicht leer sein."
  if $DRY_RUN; then
    plan "Schlüssel verschlüsselt nach $out schreiben"
    return 0
  fi
  plain="$(tmp_dir)/keys.txt"
  (
    umask 077
    {
      printf '# Zorma IPAM – Schlüsselmaterial vom %s\n' "$(date -u +%FT%TZ)"
      printf '# Wiederherstellen: Dateien unter <IPAM_HOME>/config/secrets/ ablegen und setup.sh install ausführen.\n'
      local name
      for name in app_encryption_key app_secret_key; do
        printf '%s=%s\n' "$name" "$(cat "$(secret_dir)/$name")"
      done
    } >"$plain"
  )
  (umask 077 && openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -md sha256 -salt -in "$plain" -out "$out" -pass "file:$pass_file")
  chmod 0600 "$out"
  ok "Verschlüsselt nach $out geschrieben."
  info "Entschlüsseln: openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -md sha256 -in $out"
  info "Bewahren Sie Datei und Passphrase getrennt von den Backups auf."
}

# remove_job_services: entfernt einmalige Job-Dienste, die an den Stack-Netzen hängen.
remove_job_services() {
  local name
  while IFS= read -r name; do
    [[ $name =~ ^ipam-(job|setup)-[A-Za-z0-9._-]+$ ]] || continue
    docker service rm "$name" >/dev/null 2>&1 || true
  done < <(docker service ls --format '{{.Name}}' 2>/dev/null || true)
}

cmd_uninstall() {
  require_root
  lock_home
  env_load
  local domain=${ENVF[IPAM_DOMAIN]:-uninstall}
  info "Entfernt den Stack '$STACK_NAME' und die zugehörigen Docker Secrets."
  info "Die Datenbank (Volume ipam_db_data) und $IPAM_HOME bleiben erhalten, außer mit --purge-data bzw. --purge-home."
  $OPT_PURGE_DATA && warn "--purge-data löscht die Datenbank und die Caddy-Daten (Zertifikate) unwiderruflich."
  $OPT_PURGE_HOME && warn "--purge-home löscht $IPAM_HOME einschließlich config/secrets, state und ALLER Backups."
  confirm_destructive "Zorma IPAM wird deinstalliert." "$domain"
  if $DRY_RUN; then
    plan "docker stack rm $STACK_NAME"
    plan "docker secret rm ipam_*"
    $OPT_PURGE_DATA && plan "docker volume rm ipam_db_data ipam_caddy_data ipam_caddy_config"
    $OPT_PURGE_HOME && plan "rm -rf $IPAM_HOME"
    return 0
  fi
  if docker stack ls --format '{{.Name}}' 2>/dev/null | grep -qx "$STACK_NAME"; then
    step "Stack entfernen"
    # Übrig gebliebene Job-Dienste von ipamctl (ipam-job-*) und setup.sh (ipam-setup-*) hängen an den
    # Stack-Netzen und würden deren Entfernen blockieren.
    remove_job_services
    docker stack rm "$STACK_NAME" >/dev/null || {
      warn "docker stack rm war nicht vollständig – neuer Versuch."
      remove_job_services
      sleep 5
      docker stack rm "$STACK_NAME" >/dev/null || die "$EX_ERROR" "Der Stack $STACK_NAME ließ sich nicht entfernen."
    }
    local waited=0
    while ((waited < 120)) && [[ -n $(docker ps -q --filter "label=com.docker.stack.namespace=$STACK_NAME") ]]; do
      sleep 2
      waited=$((waited + 2))
    done
    sleep 3
  else
    info "Der Stack $STACK_NAME läuft nicht."
  fi
  local secret removed=0
  while IFS= read -r secret; do
    [[ $secret =~ ^ipam_(db_root_password|db_app_password|db_migrate_password|app_secret_key|app_encryption_key|updater_token|smtp_password|entra_client_secret|tls_cert|tls_key)_v[0-9]+$ ]] || continue
    docker secret rm "$secret" >/dev/null 2>&1 && removed=$((removed + 1))
  done < <(docker secret ls --format '{{.Name}}' 2>/dev/null || true)
  ok "$removed Docker Secrets entfernt"
  if $OPT_PURGE_DATA; then
    local volume
    for volume in ipam_db_data ipam_caddy_data ipam_caddy_config; do
      if docker volume rm "$volume" >/dev/null 2>&1; then
        info "Volume $volume gelöscht"
      else
        warn "Volume $volume nicht gelöscht (nicht vorhanden oder in Benutzung)."
      fi
    done
  fi
  if $OPT_PURGE_HOME; then
    [[ -n $IPAM_HOME && $IPAM_HOME != / && $IPAM_HOME == /* ]] || die "$EX_ERROR" "Unsicherer Pfad für --purge-home: $IPAM_HOME"
    rm -rf -- "$IPAM_HOME"
    ok "$IPAM_HOME gelöscht"
  fi
  ok "Zorma IPAM wurde deinstalliert."
  info "Der Swarm bleibt bestehen (docker swarm leave --force entfernt ihn)."
}

# --- Aufruf ----------------------------------------------------------------------------------------
usage() {
  cat <<'EOF'
Zorma IPAM – setup.sh

Aufruf: setup.sh <befehl> [optionen]

Befehle:
  install             Erstinstallation (Docker/Swarm prüfen, Fragen, Secrets, ipamctl, erster Administrator)
  update              Update auf die neueste (oder --version) Version des Kanals
  status              Version, Dienste, Gesundheit, letztes Backup
  backup              Sofort ein Backup erstellen
  restore <datei>     Datenbank aus einem Backup wiederherstellen (ersetzt den aktuellen Stand)
  rollback            Zurück auf die Vorversion
  config [show|set K=V…]  Konfiguration ändern und anwenden
  reset-admin         Neuen Einmal-Link für ein lokales Administrator-Konto erzeugen
  export-keys         Verschlüsselungsschlüssel passphrase-verschlüsselt exportieren
  uninstall           Stack entfernen (--purge-data: Datenbank, --purge-home: alles unter IPAM_HOME)

Optionen:
  --non-interactive   Keine Rückfragen; Werte aus --config bzw. IPAM_*-Variablen
  --config <datei>    Konfigurationsdatei mit IPAM_*=Wert-Zeilen (Vorrang haben Umgebungsvariablen)
  --yes, -y           Bestätigungen überspringen
  --dry-run           Nur prüfen und den Plan ausgeben, nichts verändern
  --ipam-home <pfad>  Installationsverzeichnis (Standard /opt/zorma-ipam)
  --version <X.Y.Z>   Zielversion (install, update)
  --channel <kanal>   stable oder beta (update; dauerhaft ändern: config)
  --manifest <datei> --signature <datei>   lokales Release statt Kanal-Index
  --email <mail> --name <name>             für reset-admin
  --output <datei>    Ausgabe für export-keys
  --identity <datei>  age-Schlüssel zum Entschlüsseln eines Backups (restore)
  --json              ipamctl-Ausgabe als JSON-Zeilen
  --help, -h          diese Hilfe
  --setup-version     Version von setup.sh

Exit-Codes: wie ipamctl – 0 ok · 1 Fehler · 2 Aufruf · 3 Preflight · 4 Manifest abgelehnt ·
5 beschäftigt · 6 fehlgeschlagen, zurückgerollt · 7 fehlgeschlagen, nicht zurückgerollt · 8 nichts zu tun.

Konfiguration (IPAM_*, auch in --config): IPAM_DOMAIN, IPAM_BASE_URL, IPAM_TLS_MODE, IPAM_ACME_EMAIL,
IPAM_TLS_CERT_FILE, IPAM_TLS_KEY_FILE, IPAM_CHANNEL, IPAM_SMTP_HOST/PORT/USER/FROM/SECURITY,
IPAM_SMTP_PASSWORD_FILE, IPAM_ENTRA_TENANT_ID/CLIENT_ID/CLIENT_SECRET_FILE (optional),
IPAM_ADMIN_EMAIL/NAME/PASSWORD_FILE, IPAM_BACKUP_CRON/RETENTION_DAILY/RETENTION_WEEKLY/AGE_RECIPIENTS,
IPAM_SWARM_ADVERTISE_ADDR, IPAM_INSTALL_DOCKER, IPAM_INSTALL_PACKAGES, IPAM_EXPORT_PASSPHRASE_FILE.
Secrets werden nie als Wert, sondern als *_FILE übergeben. Details: docs/installation.md
EOF
}

parse_args() {
  while (($# > 0)); do
    case $1 in
      --non-interactive) NON_INTERACTIVE=true ;;
      --yes | -y) ASSUME_YES=true ;;
      --dry-run) DRY_RUN=true ;;
      --json) OPT_JSON=true ;;
      --purge-data) OPT_PURGE_DATA=true ;;
      --purge-home) OPT_PURGE_HOME=true ;;
      --config | --ipam-home | --version | --channel | --manifest | --signature | --output | --email | --name | --identity)
        (($# >= 2)) || die "$EX_USAGE" "$1 braucht einen Wert."
        case $1 in
          --config) CONFIG_FILE=$2 ;;
          --ipam-home) IPAM_HOME=$2 ;;
          --version) OPT_VERSION=$2 ;;
          --channel) OPT_CHANNEL=$2 ;;
          --manifest) OPT_MANIFEST=$2 ;;
          --signature) OPT_SIGNATURE=$2 ;;
          --output) OPT_OUTPUT=$2 ;;
          --email) OPT_EMAIL=$2 ;;
          --name) OPT_NAME=$2 ;;
          --identity) OPT_IDENTITY=$2 ;;
        esac
        shift
        ;;
      --config=* | --ipam-home=* | --version=* | --channel=* | --manifest=* | --signature=* | --output=* | --email=* | --name=* | --identity=*)
        parse_args "${1%%=*}" "${1#*=}"
        ;;
      --help | -h)
        usage
        exit "$EX_OK"
        ;;
      --setup-version)
        printf '%s\n' "$SETUP_VERSION"
        exit "$EX_OK"
        ;;
      -*) die "$EX_USAGE" "Unbekannte Option: $1 (siehe --help)" ;;
      *)
        if [[ -z $COMMAND ]]; then
          COMMAND=$1
        else
          POSITIONALS+=("$1")
        fi
        ;;
    esac
    shift
  done
}

main() {
  parse_args "$@"
  [[ -n $COMMAND ]] || {
    usage >&2
    exit "$EX_USAGE"
  }
  case $COMMAND in
    install | update | status | backup | restore | rollback | config | reset-admin | export-keys | uninstall) ;;
    help)
      usage
      exit "$EX_OK"
      ;;
    *) die "$EX_USAGE" "Unbekannter Befehl: $COMMAND (siehe --help)" ;;
  esac
  [[ -z $OPT_VERSION ]] || valid_version "$OPT_VERSION" || die "$EX_USAGE" "Ungültige Version: $OPT_VERSION"
  [[ -z $OPT_CHANNEL || $OPT_CHANNEL =~ ^(stable|beta)$ ]] || die "$EX_USAGE" "Ungültiger Kanal: $OPT_CHANNEL (stable oder beta)"
  # Konfigurationsdatei zuerst (Umgebung und --ipam-home haben Vorrang), dann der Standardpfad.
  [[ -z $CONFIG_FILE ]] || load_config_file "$CONFIG_FILE"
  IPAM_HOME=${IPAM_HOME:-$DEFAULT_IPAM_HOME}
  [[ $IPAM_HOME == /* ]] || die "$EX_USAGE" "IPAM_HOME/--ipam-home muss ein absoluter Pfad sein."
  IPAM_HOME=${IPAM_HOME%/}
  export IPAM_HOME
  check_env_keys
  case $COMMAND in
    install) cmd_install ;;
    update) cmd_update ;;
    status) cmd_status ;;
    backup) cmd_backup ;;
    restore) cmd_restore ;;
    rollback) cmd_rollback ;;
    config) cmd_config ;;
    reset-admin) cmd_reset_admin ;;
    export-keys) cmd_export_keys ;;
    uninstall) cmd_uninstall ;;
  esac
}

# Nur ausführen, wenn direkt aufgerufen (bats lädt die Datei mit `source`).
if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  main "$@"
fi
