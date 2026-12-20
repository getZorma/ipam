#!/usr/bin/env bash
# Trägt die öffentlichen Release-Schlüssel vor dem Bauen ein (Release-Pipeline, AP-B9):
#
#   1. Repository-Variable RELEASE_PUBLIC_KEYS (JSON-Liste [{"id":…,"key":…}], primär + Reserve)
#      → updater/keys/trusted-keys.json (wird in das Updater-Image und in ipamctl eingebettet)
#   2. deploy/embed-keys.sh → Block EMBEDDED_KEYS in setup.sh
#
# Ein Schlüsselsatz für beide: setup.sh prüft damit das Manifest vor der Installation, der
# Updater bei jedem Update. Bricht ab, wenn die Variable fehlt oder ungültig ist oder wenn danach
# noch Platzhalter in setup.sh stehen – ein Release ohne Schlüssel ließe sich nicht installieren.
#
#   RELEASE_PUBLIC_KEYS='[…]' scripts/ci/embed-release-keys.sh [<trusted-keys.json> [<setup.sh>]]
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
keys_file="${1:-$root/updater/keys/trusted-keys.json}"
setup="${2:-$root/setup.sh}"

fail() {
	echo "embed-release-keys: $*" >&2
	exit 1
}

[[ -n ${RELEASE_PUBLIC_KEYS:-} ]] || fail "RELEASE_PUBLIC_KEYS ist nicht gesetzt (Repository-Variable)"

# Form prüfen: mindestens ein Schlüssel, eindeutige IDs, 32 Byte Base64 – und nur öffentliche Teile.
printf '%s' "$RELEASE_PUBLIC_KEYS" | jq -e '
	type == "array" and length >= 1
	and all(.[]; type == "object"
		and (keys - ["id", "key"] == [])
		and (.id | type == "string" and test("^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$"))
		and (.key | type == "string" and test("^[A-Za-z0-9+/]{43}=$")))
	and ([.[].id] | unique | length) == length
' >/dev/null || fail "RELEASE_PUBLIC_KEYS muss eine JSON-Liste aus {\"id\", \"key\"} sein (Ed25519, 32 Byte Base64)"

if printf '%s' "$RELEASE_PUBLIC_KEYS" | grep -q 'PRIVATE KEY'; then
	fail "RELEASE_PUBLIC_KEYS enthält einen privaten Schlüssel"
fi

tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
jq --argjson keys "$RELEASE_PUBLIC_KEYS" '.keys = $keys' "$keys_file" >"$tmp"
cat "$tmp" >"$keys_file"
echo "embed-release-keys: $(jq '.keys | length' "$keys_file") Schlüssel in ${keys_file#"$root"/} eingetragen."

"$root/deploy/embed-keys.sh" "$keys_file" "$setup"

block=$(sed -n '/^# BEGIN EMBEDDED KEYS$/,/^# END EMBEDDED KEYS$/p' "$setup")
if grep -q 'PLACEHOLDER-' <<<"$block"; then
	fail "im Block EMBEDDED_KEYS von ${setup#"$root"/} stehen noch Platzhalter-Schlüssel"
fi
for id in $(jq -r '.keys[].id' "$keys_file"); do
	grep -q "^  \"$id:" <<<"$block" || fail "Schlüssel $id fehlt in ${setup#"$root"/}"
done
bash -n "$setup" || fail "${setup#"$root"/} ist nach dem Eintragen kein gültiges Shell-Skript"
