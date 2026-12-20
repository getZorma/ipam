#!/usr/bin/env bash
# Trägt die öffentlichen Release-Schlüssel aus updater/keys/trusted-keys.json in den Block
# EMBEDDED_KEYS von setup.sh ein (Release-Pipeline, AP-B9). Ein Schlüsselsatz für beide:
# ipamctl bettet die JSON-Datei beim Bündeln ein, setup.sh bekommt dieselben Schlüssel.
#
#   deploy/embed-keys.sh [<trusted-keys.json> [<setup.sh>]]
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
keys_file="${1:-$root/updater/keys/trusted-keys.json}"
setup="${2:-$root/setup.sh}"

count=$(jq '.keys | length' "$keys_file")
if [[ $count -eq 0 ]]; then
	echo "embed-keys: $keys_file enthält keine Schlüssel – setup.sh bleibt unverändert." >&2
	exit 0
fi

block=$(jq -r '.keys[] | select((.key | test("^[A-Za-z0-9+/]{43}=$"))) | "  \"\(.id):\(.key)\""' "$keys_file")
[[ -n $block ]] || {
	echo "embed-keys: kein gültiger Schlüssel (Base64, 32 Byte) in $keys_file" >&2
	exit 1
}

tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
awk -v block="$block" '
	/^# BEGIN EMBEDDED KEYS$/ { print; print "EMBEDDED_KEYS=("; print block; print ")"; skip = 1; next }
	/^# END EMBEDDED KEYS$/ { skip = 0 }
	!skip { print }
' "$setup" >"$tmp"
grep -q '^# END EMBEDDED KEYS$' "$tmp" || {
	echo "embed-keys: Markierungen in $setup nicht gefunden" >&2
	exit 1
}
cat "$tmp" >"$setup"
echo "embed-keys: $(printf '%s\n' "$block" | wc -l) Schlüssel in $setup eingetragen."
