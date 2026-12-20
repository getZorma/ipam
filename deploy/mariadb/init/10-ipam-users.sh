#!/bin/sh
# Zorma IPAM – legt beim ERSTEN Start der Datenbank die Benutzer `ipam_app` und `ipam_migrate`
# an (AP-B5; Rechte: docs/contracts/datenbank.md). Das offizielle MariaDB-Image führt Skripte
# aus /docker-entrypoint-initdb.d nur aus, wenn das Datenverzeichnis leer ist.
#
#   ipam_migrate   alle Rechte auf die Datenbank (DDL, Trigger, Audit-Löschlauf), WITH GRANT OPTION
#   ipam_app       zunächst OHNE Rechte. Die Tabellenrechte (DML; auf audit_log nur SELECT, INSERT)
#                  setzt `sync-grants.sh` nach jeder Migration, weil MariaDB ein Recht nicht für
#                  eine Tabelle zurücknehmen kann, das auf Datenbankebene gewährt wurde.
#
# Passwörter kommen aus den Docker-Secrets (nie aus der Umgebung):
#   /run/secrets/db_app_password, /run/secrets/db_migrate_password
set -eu

DB_NAME="${MARIADB_DATABASE:-ipam}"
APP_USER="${IPAM_DB_APP_USER:-ipam_app}"
MIGRATE_USER="${IPAM_DB_MIGRATE_USER:-ipam_migrate}"
APP_PASSWORD_FILE="${IPAM_DB_APP_PASSWORD_FILE:-/run/secrets/db_app_password}"
MIGRATE_PASSWORD_FILE="${IPAM_DB_MIGRATE_PASSWORD_FILE:-/run/secrets/db_migrate_password}"

# Bezeichner und Passwörter für SQL-Literale maskieren (Backslash, Hochkomma).
sql_escape() {
	printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e "s/'/''/g"
}

read_secret() {
	[ -r "$1" ] || {
		echo "ipam-init: Secret $1 fehlt" >&2
		exit 1
	}
	tr -d '\r\n' <"$1"
}

case "$DB_NAME$APP_USER$MIGRATE_USER" in
*[!A-Za-z0-9_]*)
	echo "ipam-init: Datenbank- und Benutzernamen dürfen nur [A-Za-z0-9_] enthalten" >&2
	exit 1
	;;
esac

app_password=$(sql_escape "$(read_secret "$APP_PASSWORD_FILE")")
migrate_password=$(sql_escape "$(read_secret "$MIGRATE_PASSWORD_FILE")")

# Root meldet sich über den Socket des temporären Init-Servers an.
MYSQL_PWD="${MARIADB_ROOT_PASSWORD:-}"
export MYSQL_PWD
mariadb --protocol=socket --user=root <<SQL
CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS '${APP_USER}'@'%' IDENTIFIED BY '${app_password}';
CREATE USER IF NOT EXISTS '${MIGRATE_USER}'@'%' IDENTIFIED BY '${migrate_password}';
ALTER USER '${APP_USER}'@'%' IDENTIFIED BY '${app_password}';
ALTER USER '${MIGRATE_USER}'@'%' IDENTIFIED BY '${migrate_password}';
GRANT ALL PRIVILEGES ON \`${DB_NAME}\`.* TO '${MIGRATE_USER}'@'%' WITH GRANT OPTION;
FLUSH PRIVILEGES;
SQL
echo "ipam-init: Datenbank ${DB_NAME} und Benutzer ${APP_USER}, ${MIGRATE_USER} angelegt"
