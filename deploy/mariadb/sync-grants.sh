#!/bin/sh
# Zorma IPAM – setzt die Tabellenrechte des Benutzers `ipam_app` (AP-B5; Vertrag:
# docs/contracts/datenbank.md „Datenbankbenutzer“):
#
#   alle Tabellen        SELECT, INSERT, UPDATE, DELETE
#   audit_log            nur SELECT, INSERT  (append-only; den Löschlauf macht ipam_migrate)
#   __drizzle_migrations nur SELECT
#
# MariaDB kann ein auf Datenbankebene gewährtes Recht nicht für eine einzelne Tabelle zurück-
# nehmen. Deshalb gibt es kein Recht auf `ipam.*`, sondern je Tabelle eines – und dieses Skript
# muss nach JEDER Migration laufen (`ipamctl` im Schritt `migrate`, unmittelbar danach).
# Idempotent; nimmt außerdem Rechte zurück, die ipam_app auf Datenbankebene bekäme.
#
# Umgebung:
#   DB_HOST                    leer = lokaler Socket (im MariaDB-Container)
#   DB_PORT                    Standard 3306
#   DB_NAME                    Standard ipam
#   DB_APP_USER                Standard ipam_app
#   DB_ADMIN_USER              Standard root (alternativ ipam_migrate, hat GRANT OPTION)
#   DB_ADMIN_PASSWORD_FILE     Datei mit dem Passwort des Admin-Benutzers (Pflicht)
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

{
	# Rechte auf Datenbankebene würden die Tabellenregeln aushebeln: zurücknehmen, falls vorhanden.
	run_sql "SELECT COUNT(*) FROM information_schema.SCHEMA_PRIVILEGES WHERE GRANTEE = \"${grantee}\" AND TABLE_SCHEMA = '${DB_NAME}'" "$@" | {
		read -r count
		if [ "${count:-0}" -gt 0 ]; then
			echo "REVOKE ALL PRIVILEGES ON \`${DB_NAME}\`.* FROM ${grantee};"
		fi
	}
	# Auf audit_log darf nur SELECT/INSERT übrig bleiben (UPDATE/DELETE zurücknehmen, falls vorhanden).
	run_sql "SELECT PRIVILEGE_TYPE FROM information_schema.TABLE_PRIVILEGES WHERE GRANTEE = \"${grantee}\" AND TABLE_SCHEMA = '${DB_NAME}' AND TABLE_NAME = 'audit_log' AND PRIVILEGE_TYPE NOT IN ('SELECT', 'INSERT')" "$@" |
		while IFS= read -r privilege; do
			echo "REVOKE ${privilege} ON \`${DB_NAME}\`.\`audit_log\` FROM ${grantee};"
		done
	run_sql "SELECT table_name FROM information_schema.tables WHERE table_schema = '${DB_NAME}' AND table_type = 'BASE TABLE' ORDER BY table_name" "$@" |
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
		done
	echo "FLUSH PRIVILEGES;"
} >"$sql"

mariadb "$@" --database="$DB_NAME" <"$sql"
echo "sync-grants: Rechte von ${APP_USER} auf ${DB_NAME} gesetzt ($(grep -c '^GRANT' "$sql") Tabellen)"
