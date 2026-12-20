# Datenbank: Objekte, Rechte, Schutzmechanismen

Stand: AP-00 · Quelle: `src/server/db/schema/**`, `drizzle/0000_init.sql`,
`drizzle/0001_protection_triggers.sql` · verifiziert gegen MariaDB 10.11 und 11.8.

## Tabellen

| Bereich    | Tabellen                                                                                                                                                      |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stammdaten | `address_spaces`, `sites`, `vlans`, `customers`                                                                                                               |
| IPAM       | `prefixes`, `network_settings`, `network_dns_servers`, `network_gateways`, `dhcp_ranges`, `ip_addresses`, `assignment_history`                                |
| Benutzer   | `users`, `role_assignments`                                                                                                                                   |
| Auth       | `user_identities`, `sessions`, `user_tokens`, `user_totp`, `user_recovery_codes`, `api_tokens`, `auth_providers`, `entra_role_mappings`, `rate_limit_buckets` |
| System     | `system_state`, `audit_log`, `import_jobs`                                                                                                                    |
| VPN        | `vpn_transfer_pools`, `vpn_tunnels`, `vpn_endpoints`, `vpn_routes`                                                                                            |
| Migration  | `__drizzle_migrations`                                                                                                                                        |

Konventionen: `BIGINT UNSIGNED`-IDs, `DATETIME(3)` in UTC, IPs als `BINARY(16)` (IPv4 links mit
Nullen aufgefüllt) plus `family`, JSON als `LONGTEXT` + `CHECK (JSON_VALID(…))`, Soft-Delete mit
generierter Spalte `live` (1 | NULL) in jedem UNIQUE-Index.

Die Bereichsspalten heißen in der Datenbank **`ip_start` / `ip_end`** (`START`/`END` sind
SQL-Schlüsselwörter), im Drizzle-Schema `start` / `end`. `system_state` verwendet `state_key`.

## Eindeutigkeit ohne VRFs

| Tabelle        | Index                                                                |
| -------------- | -------------------------------------------------------------------- |
| `prefixes`     | `UNIQUE (family, ip_start, prefix_len, live)`                        |
| `ip_addresses` | `UNIQUE (family, address)` – kein Soft-Delete, Freigeben löscht hart |

Sperrobjekt für Strukturänderungen: `SELECT family FROM address_spaces WHERE family = ? FOR UPDATE`
(`lockAddressSpace(tx, family)`). Sperrreihenfolge: Adressraum → Netzzeile → Adresse.

## Trigger

| Trigger                     | Wirkung                                                                          | Meldung (`SQLSTATE 45000`)        |
| --------------------------- | -------------------------------------------------------------------------------- | --------------------------------- |
| `ip_addresses_bi/bu/bd`     | Zeilen mit `status = 'gateway'` nur mit `@ipam_network_edit = 1` schreibbar      | `ipam:gateway_protected`          |
| `ip_addresses_bu`           | Status `gateway` erst ablegen, nachdem die `network_gateways`-Zeile gelöscht ist | `ipam:gateway_row_exists`         |
| `ip_addresses_bi/bu`        | Adresse liegt in einem aktiven Prefix mit `kind = 'network'` …                   | `ipam:address_prefix_not_network` |
|                             | … und innerhalb seines Bereichs, gleiche Familie                                 | `ipam:address_outside_network`    |
| `network_gateways_bi/bu/bd` | Jeder Schreibzugriff nur mit `@ipam_network_edit = 1`                            | `ipam:gateway_protected`          |
| `network_gateways_bi/bu`    | Adresszeile gehört zum selben Netz und hat `status = 'gateway'`                  | `ipam:gateway_address_mismatch`   |
| `audit_log_bu`              | Keine Änderung                                                                   | `ipam:audit_immutable`            |
| `audit_log_bd`              | Löschen nur mit `@ipam_audit_purge = 1` (Aufbewahrungs-Löschlauf)                | `ipam:audit_immutable`            |

`@ipam_network_edit` setzt ausschließlich `withNetworkEditContext(tx, fn)`
(`src/server/db/network-edit-context.ts`) und setzt sie im `finally` zurück. Zusätzlich gilt
der Fremdschlüssel `network_gateways.ip_address_id → ip_addresses.id ON DELETE RESTRICT`.
Die Abbildung der Meldungen auf Fehlerklassen steht in `src/server/db/errors.ts`.

## Datenbankbenutzer (Produktion, AP-B5)

| Benutzer       | Rechte                                                                                                                                                                                                                      |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ipam_app`     | `SELECT, INSERT, UPDATE, DELETE` auf alle Tabellen der Datenbank; auf **`audit_log` nur `SELECT, INSERT`**; `EXECUTE` nicht nötig. Kein DDL.                                                                                |
| `ipam_migrate` | Alle Rechte auf die Datenbank inkl. `CREATE`, `ALTER`, `DROP`, `INDEX`, `TRIGGER`, `REFERENCES`; nur vom Migrations-Job genutzt. Führt auch den Audit-Löschlauf aus (`DELETE` auf `audit_log` mit `@ipam_audit_purge = 1`). |

Server-Einstellungen: `character-set-server = utf8mb4`, `default-time-zone = '+00:00'`,
strikter `sql_mode`, `innodb_strict_mode = ON` (siehe `deploy/dev/mariadb.cnf`).

## `system_state`

| `state_key`    | Wert (Schema)                          | Schreiber                           |
| -------------- | -------------------------------------- | ----------------------------------- |
| `schema_meta`  | `schemaMetaSchema`                     | `scripts/migrate.mjs`               |
| `maintenance`  | `maintenanceStateSchema`               | `ipamctl` (per SQL), App nur lesend |
| `auth_policy`  | `authPolicySchema` (`requireStaff2fa`) | App (`/admin/settings`)             |
| `update_check` | `updateCheckStateSchema`               | App (Update-Check)                  |
