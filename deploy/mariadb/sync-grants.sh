#!/bin/sh
# Zorma IPAM – setzt die Tabellenrechte des Benutzers `ipam_app` (AP-B5; Vertrag:
# docs/contracts/datenbank.md „Datenbankbenutzer“):
#
#   alle Tabellen        SELECT, INSERT, UPDATE, DELETE
#   audit_log            nur SELECT, INSERT  (append-only; den Löschlauf macht ipam_migrate)
#   __drizzle_migrations nur SELECT
#
# MariaDB kann ein auf Datenbankebene gewährtes Recht nicht für eine einzelne Tabelle zurück-
# nehmen. Deshalb gibt es kein Recht auf `ipam.*`, sondern je Tabelle eines – und neue Tabellen
# (Migrationen) brauchen neue Rechte. Im Stack läuft das Skript deshalb als Dienst `dbgrants` im
# Schleifenmodus (SYNC_INTERVAL): Es erkennt neue Tabellen binnen weniger Sekunden und hängt
# damit weder von der Reihenfolge der Deploy-Schritte noch von `ipamctl` ab.
# Idempotent; nimmt außerdem Rechte zurück, die ipam_app auf Datenbankebene bekäme.
#
# Umgebung:
#   DB_HOST                    leer = lokaler Socket (im MariaDB-Container)
#   DB_PORT                    Standard 3306
#   DB_NAME                    Standard ipam
#   DB_APP_USER                Standard ipam_app
#   DB_ADMIN_USER              Standard root (alternativ ipam_migrate, hat GRANT OPTION)
#   DB_ADMIN_PASSWORD_FILE     Datei mit dem Passwort des Admin-Benutzers (Pflicht)
#   SYNC_INTERVAL              Sekunden; gesetzt = Dauerbetrieb (neue Tabellen erkennen, alle
#                              5 Minuten zusätzlich vollständig abgleichen), leer = einmal
set -eu

DB_NAME="${DB_NAME:-ipam}"
APP_USER="${DB_APP_USER:-ipam_app}"
ADMIN_USER="${DB_ADMIN_USER:-root}"
PASSWORD_FILE="${DB_ADMIN_PASSWORD_FILE:-}"

case "$DB_NAME$APP_USER" in
*[!A-Za-z0-9_]*)
	echo "sync-grants: Datenbank- und Benutzername dürfen nur [A-Za-z0-9_] enthalten" >&2
	exit 2
	;;
esac
if [ -z "$PASSWORD_FILE" ] || [ ! -r "$PASSWORD_FILE" ]; then
	echo "sync-grants: DB_ADMIN_PASSWORD_FILE fehlt oder ist nicht lesbar" >&2
	exit 2
fi

MYSQL_PWD=$(tr -d '\r\n' <"$PASSWORD_FILE")
export MYSQL_PWD

set -- --user="$ADMIN_USER" --batch --skip-column-names
if [ -n "${DB_HOST:-}" ]; then
	set -- "$@" --protocol=tcp --host="$DB_HOST" --port="${DB_PORT:-3306}"
else
	set -- "$@" --protocol=socket
fi

sql=$(mktemp)
trap 'rm -f "$sql"' EXIT

# run_sql <anweisung> <mariadb-optionen…>
run_sql() {
	statement=$1
	shift
	mariadb "$@" --execute="$statement"
}

grantee="'${APP_USER}'@'%'"

list_tables() {
	run_sql "SELECT table_name FROM information_schema.tables WHERE table_schema = '${DB_NAME}' AND table_type = 'BASE TABLE' ORDER BY table_name" "$@"
}

# REVOKE schlägt fehl, wenn es das Recht nicht gibt (1141 Datenbank/Tabelle: 1147). Das ist der
# Normalfall und kein Fehler; jede andere Meldung bricht ab. (information_schema zeigt dem
# Migrationsbenutzer die Rechte anderer Konten nicht, deshalb wird nicht vorab gesucht.)
revoke_if_granted() {
	revoke_statement=$1
	shift
	if ! output=$(run_sql "$revoke_statement" "$@" 2>&1); then
		case "$output" in
		*"ERROR 1141"* | *"ERROR 1147"*) ;;
		*)
			echo "sync-grants: $output" >&2
			return 1
			;;
		esac
	fi
}

# apply_grants <mariadb-optionen…>
apply_grants() {
	# Rechte auf Datenbankebene würden die Tabellenregeln aushebeln; auf audit_log zählt nur das,
	# was unten gewährt wird.
	revoke_if_granted "REVOKE ALL PRIVILEGES ON \`${DB_NAME}\`.* FROM ${grantee}" "$@" || return 1
	revoke_if_granted "REVOKE ALL PRIVILEGES ON \`${DB_NAME}\`.\`audit_log\` FROM ${grantee}" "$@" || return 1
	list_tables "$@" |
		while IFS= read -r table; do
			case "$table" in
			*[!A-Za-z0-9_]*) continue ;;
			esac
			case "$table" in
			audit_log)
				echo "GRANT SELECT, INSERT ON \`${DB_NAME}\`.\`${table}\` TO ${grantee};"
				;;
			__drizzle_migrations)
				echo "GRANT SELECT ON \`${DB_NAME}\`.\`${table}\` TO ${grantee};"
				;;
			*)
				echo "GRANT SELECT, INSERT, UPDATE, DELETE ON \`${DB_NAME}\`.\`${table}\` TO ${grantee};"
				;;
			esac
		done >"$sql"
	mariadb "$@" --database="$DB_NAME" <"$sql" || return 1
	echo "sync-grants: Rechte von ${APP_USER} auf ${DB_NAME} gesetzt ($(grep -c "^GRANT" "$sql") Tabellen)"
}

if [ -z "${SYNC_INTERVAL:-}" ]; then
	apply_grants "$@"
	exit $?
fi

case "$SYNC_INTERVAL" in
*[!0-9]* | "")
	echo "sync-grants: SYNC_INTERVAL muss eine Zahl sein" >&2
	exit 2
	;;
esac
last=""
idle=0
full=$((300 / SYNC_INTERVAL))
while true; do
	if tables=$(list_tables "$@" 2>/dev/null) && [ -n "$tables" ]; then
		if [ "$tables" != "$last" ] || [ "$idle" -ge "$full" ]; then
			# Fehler (DB noch nicht bereit, Migration läuft) sind im Dauerbetrieb kein Grund zum Beenden.
			if (apply_grants "$@"); then
				last=$tables
				idle=0
			fi
		else
			idle=$((idle + 1))
		fi
	fi
	sleep "$SYNC_INTERVAL"
done
