# Plan A – Kern: Datenmodell, Rechte, Kernfunktionen, Frontend, Arbeitspakete

Stand: 2026-12-19 · Status: Entwurf zur Abstimmung · Umfang: IPAM-Kern.
Nicht in diesem Dokument (Planer B): Login-Verfahren (M365/Entra + lokal), Sessions, VPN, Docker Stack, Updater, Security-Härtung. Berührungspunkte stehen in [§7](#7-schnittstellen-zu-plan-b).

## 0. Grundentscheidungen

| Thema | Entscheidung | Begründung |
|---|---|---|
| ORM | **Drizzle ORM** + `mysql2` | Der Kern besteht aus Bereichsabfragen, Tupel-`IN`, `SELECT … FOR UPDATE` und `BINARY(16)`-Spalten. Drizzle bildet das typisiert ab (`customType`, `sql`-Fragmente, `.for('update')`); bei Prisma liefe genau dieser Teil über `$queryRaw` ohne Typsicherheit. Migrationen sind reine SQL-Dateien im Repo und laufen programmatisch (`migrate()` aus `drizzle-orm/mysql2/migrator`) ohne CLI im Image; handgeschriebenes SQL (Trigger, generierte Spalten, CHECKs) ist dort problemlos möglich. |
| IP-Speicherung | `BINARY(16)` Start/Ende + `family` + `prefix_len` + kanonische Textspalte | siehe [§1.1](#11-ip-speicherung) |
| IP-Arithmetik | eigenes Modul `src/lib/ip` auf `bigint`; Parsen/Formatieren über `ipaddr.js` | Parsen ist der fehleranfällige Teil (RFC 5952, Kurzformen); die Arithmetik (Maske, Bereich, Ausrichten, Teilen) sind ca. 200 Zeilen und werden mit Property-Tests (`fast-check`) abgesichert. |
| „frei“ | wird **nie gespeichert**, immer berechnet | Bei IPv6 zwingend (2^64 Adressen pro Netz); gilt einheitlich auch für IPv4 und für freie Blöcke in Containern. |
| Mandantentrennung | ausschließlich im Service-Layer, Lesezugriffe nur mit Sichtbarkeitsobjekt | MariaDB hat kein Row-Level-Security, siehe [§2.4](#24-durchsetzung-zentraler-zugriffspfad) |
| Rollen | feste Rollen im Code (Rolle → Rechte), Zuordnung Benutzer↔Rolle↔Scope in der DB | prüfbar, testbar, kein Rechte-Editor in v1 |
| UI | shadcn/ui (Radix + Tailwind v4), TanStack Table, react-hook-form + Zod, next-intl | siehe [§4.3](#43-ui-bibliothek) |
| MariaDB | ≥ 10.11 LTS (Empfehlung 11.8 LTS), InnoDB, `utf8mb4`, strikter `sql_mode`, alle Zeiten `DATETIME(3)` in UTC | generierte Spalten, CHECK-Constraints und Trigger werden benötigt |

In AP-00 zu verifizieren (Drizzle führt MariaDB nicht als eigenen Dialekt): Migrationslauf gegen MariaDB, `insertId` statt `RETURNING`, generierte Spalten in `drizzle-kit generate`. JSON wird bewusst als `LONGTEXT` + `CHECK (JSON_VALID(...))` gespeichert und in der App (de)serialisiert, damit kein Treiberverhalten für den MariaDB-JSON-Alias eine Rolle spielt.

---

## 1. Domänenmodell & DB-Schema

### 1.1 IP-Speicherung

| Variante | Bewertung |
|---|---|
| MariaDB `INET6` (ab 10.5; `INET4` ab 10.10) | Nativ, validiert, lesbar im SQL-Client, 16 Byte, indexierbar. Aber: nur MariaDB; keine Arithmetik/Bitoperationen ohne `CAST`; Drizzle kennt den Typ nicht (ohnehin `customType`), `mysql2` liefert Text, der erneut geparst werden muss; IPv4 liegt in einer gemeinsamen Spalte nur als `::ffff:a.b.c.d`. Kein Vorteil für die Logik, die ohnehin in TS rechnet. |
| `VARBINARY(16)` mit 4 bzw. 16 Byte | Kompakt, aber Vergleiche über unterschiedliche Längen sind fehlerträchtig. |
| 2× `BIGINT UNSIGNED` (hi/lo) | Arithmetik in SQL möglich, aber zusammengesetzte Vergleiche und schlechte Index-Bereichsscans. |
| **`BINARY(16)` fest, IPv4 links mit Nullen aufgefüllt, plus `family`** | **Gewählt.** Byteweise Sortierung = numerische Sortierung, direkte Abbildung auf `bigint`, ein Index für Bereichsabfragen, portabel. Unlesbarkeit im SQL-Client wird durch die Textspalten `cidr` / `address_text` ausgeglichen (dienen auch der Suche und dem Export). |

`family` steht in jedem Index und jeder Abfrage vorn, damit `4.0.0.0` nie mit `::400:0` kollidiert. Eingaben werden strikt geparst: keine IPv4-Kurz-/Oktalformen, keine Zone-IDs, keine IPv4-mapped-IPv6-Adressen, Host-Bits bei Prefixen müssen 0 sein. Ausgabe immer kanonisch (RFC 5952).

### 1.2 Tabellen

Gemeinsame Spalten (nicht jeweils wiederholt): `id BIGINT UNSIGNED PK AUTO_INCREMENT`, `created_at`, `created_by`, `updated_at`, `updated_by`. Tabellen mit Soft-Delete haben zusätzlich `deleted_at`, `deleted_by` und die generierte Spalte `live TINYINT AS (IF(deleted_at IS NULL, 1, NULL)) PERSISTENT`. Sie steht in jedem UNIQUE-Index, weil MariaDB keine partiellen Indizes kennt: gelöschte Zeilen (`live = NULL`) blockieren die Eindeutigkeit nicht. Tabellen mit konkurrierender Bearbeitung haben `version INT` (optimistische Sperre).

**`sites`** (Soft-Delete) – Standorte
| Spalte | Typ | Hinweis |
|---|---|---|
| code | VARCHAR(16) | UNIQUE (code, live), z. B. `FRA1` |
| name, street, zip, city, country, description | | |

**`vrfs`** (Soft-Delete) – Adressräume; innerhalb eines VRF sind Prefixe und Adressen eindeutig
| Spalte | Typ | Hinweis |
|---|---|---|
| name | VARCHAR(64) | UNIQUE (name, live) |
| rd | VARCHAR(32) NULL | Route Distinguisher, rein informativ |
| is_default | BOOL | genau eine Zeile; wird per Seed angelegt |

`vrf_id` ist überall `NOT NULL` (NULL würde UNIQUE-Indizes aushebeln). Wer keine VRFs braucht, sieht nur „Standard“; die UI blendet VRFs dann aus. Die VRF-Zeile dient zugleich als Sperrobjekt, siehe [§1.4](#14-nebenläufigkeit).

**`vlans`** (Soft-Delete)
| Spalte | Typ | Hinweis |
|---|---|---|
| site_id | FK sites NOT NULL | |
| vid | SMALLINT | CHECK 1–4094, UNIQUE (site_id, vid, live) |
| name, description | | |

**`customers`** (Soft-Delete) – Mandanten
| Spalte | Typ | Hinweis |
|---|---|---|
| customer_no | VARCHAR(32) | UNIQUE (customer_no, live) |
| name | VARCHAR(200) | |
| status | ENUM('active','suspended') | `suspended` sperrt alle Kundenlogins dieses Mandanten |
| contact_email, internal_note | | `internal_note` nie in Kunden-DTOs |

**`prefixes`** (Soft-Delete, `version`) – Hierarchie aus Containern und Netzen
| Spalte | Typ | Hinweis |
|---|---|---|
| vrf_id | FK vrfs | |
| family | TINYINT | CHECK IN (4, 6) |
| start, end | BINARY(16) | CHECK start <= end; bei family = 4 obere 12 Byte = 0 |
| prefix_len | TINYINT UNSIGNED | CHECK <= 32 bzw. 128 |
| cidr | VARCHAR(43) | kanonischer Text |
| kind | ENUM('container','network') | Container enthält nur Prefixe; Netz ist Blatt und enthält Adressen |
| parent_id | FK prefixes NULL | vom Service gepflegt, nie vom Client gesetzt |
| site_id | FK sites NULL | NULL = standortübergreifend; hat der Elternprefix einen Standort, erbt das Kind ihn zwingend |
| name, description | VARCHAR(100), VARCHAR(500) | |
| status | ENUM('active','reserved','deprecated') | |
| customer_id | FK customers NULL | direkte Zuweisung |
| effective_customer_id | FK customers NULL | geerbt vom nächsten zugewiesenen Vorfahren oder sich selbst; nur vom Assignment-Service gepflegt; Grundlage des Mandantenfilters |
| internal_note | TEXT NULL | nur intern |

Indizes: `UNIQUE (vrf_id, family, start, prefix_len, live)`, `(vrf_id, family, start, end)`, `(parent_id)`, `(effective_customer_id)`, `(site_id)`.

**`network_settings`** (1:1 zu `prefixes` mit `kind = 'network'`, `version`) – nur über „Netz bearbeiten“ änderbar
| Spalte | Typ | Hinweis |
|---|---|---|
| prefix_id | PK, FK prefixes | |
| vlan_id | FK vlans NULL | VLAN muss zum Standort des Netzes gehören |
| dns_domain | VARCHAR(255) NULL | |
| dhcp_mode | ENUM('none','server','relay') | |
| dhcp_note | VARCHAR(255) NULL | z. B. Relay-Ziel |

**`network_dns_servers`**: PK `(prefix_id, sort)`, `address VARCHAR(45)` (darf außerhalb des Netzes liegen).

**`network_gateways`** – 0..n pro Netz, nur über „Netz bearbeiten“
| Spalte | Typ | Hinweis |
|---|---|---|
| prefix_id | FK prefixes | |
| ip_address_id | FK ip_addresses, UNIQUE, **ON DELETE RESTRICT** | jede Gateway-Adresse hat genau eine Adresszeile mit `status = 'gateway'` |
| role | ENUM('primary','secondary','vrrp_vip','hsrp_vip','fhrp_member','anycast') | `fhrp_member` = physische Routeradresse einer VRRP/HSRP-Gruppe |
| group_no | SMALLINT NULL | VRRP/HSRP-Gruppe; verbindet VIP und Member |
| priority | SMALLINT NULL | |
| device | VARCHAR(100) NULL | Routername |
| is_default_route | BOOL | das Gateway, das Hosts als Standardroute eintragen |
| sort, note | | |

Regeln (Service): Adresse liegt im Netz; nicht Netz-/Broadcastadresse (IPv4 außer /31, /32); nicht in einem DHCP-Bereich; höchstens ein `primary`; `fhrp_member` braucht eine VIP mit gleicher `group_no`.

**`dhcp_ranges`**: `prefix_id`, `start BINARY(16)`, `end BINARY(16)`, `start_text`, `end_text`, `description`. Bereiche liegen im Netz, überlappen nicht und enthalten kein Gateway. Sie werden als Bereich gespeichert, nicht als Einzeladressen.

**`ip_addresses`** (`version`, **kein** Soft-Delete) – nur belegte Adressen
| Spalte | Typ | Hinweis |
|---|---|---|
| vrf_id, family | | denormalisiert für den UNIQUE-Index |
| address | BINARY(16) | |
| address_text | VARCHAR(39) | kanonisch, für Suche/Anzeige |
| prefix_id | FK prefixes | muss `kind = 'network'` sein und die Adresse enthalten |
| status | ENUM('reserved','assigned','dhcp','gateway') | `dhcp` = feste DHCP-Reservierung; `gateway` nur über `network_gateways` |
| hostname | VARCHAR(255) NULL | |
| description | VARCHAR(500) NULL | |
| mac | CHAR(17) NULL | |
| customer_id | FK customers NULL | Einzel-IP-Zuweisung |
| staff_locked | BOOL | vom Betrieb gesperrt: Kunden dürfen die Zeile nicht ändern/freigeben (z. B. Provider-Firewall im Kundennetz) |
| internal_note | TEXT NULL | nur intern |

Indizes: `UNIQUE (vrf_id, family, address)`, `(prefix_id, address)`, `(customer_id)`, `(hostname)`, `(mac)`.

Angezeigter Status = gespeicherte Zeile, sonst „DHCP-Bereich“ falls in `dhcp_ranges`, sonst „frei“. Freigeben löscht die Zeile hart; der vollständige Vorher-Zustand steht im Audit-Log und – bei Kundenzuweisungen – in `assignment_history`.

**`assignment_history`** – Zuweisungen Netz↔Kunde und Einzel-IP↔Kunde mit Zeitraum
| Spalte | Typ | Hinweis |
|---|---|---|
| customer_id | FK customers | |
| target_type | ENUM('prefix','address') | |
| vrf_id, family, start, end, text | | Adressbereich als Wert kopiert (Adresse: start = end), bleibt nach Löschung des Objekts auswertbar |
| prefix_id / ip_address_id | BIGINT NULL | ohne FK, nur Verweis |
| assigned_at, assigned_by, released_at NULL, released_by NULL, note | | |

Indizes: `(vrf_id, family, start, end)`, `(customer_id, released_at)`. Zweck: „Wem gehörte Adresse X am Datum Y?“ (Abuse-/Behördenanfragen) ohne Audit-Log-Auswertung. Der aktuelle Zustand steht in `prefixes.customer_id` bzw. `ip_addresses.customer_id`; beides wird in derselben Transaktion geschrieben.

**`users`** (Soft-Delete; Kernspalten von A, Identitäten/Passwörter/Sessions von B)
| Spalte | Typ | Hinweis |
|---|---|---|
| type | ENUM('staff','customer') | legt fest, welche Rollen überhaupt zulässig sind |
| username | VARCHAR(64) NULL | UNIQUE (username, live) |
| email, display_name, locale | | |
| status | ENUM('invited','active','disabled') | |
| last_login_at | | |

**`role_assignments`**
| Spalte | Typ | Hinweis |
|---|---|---|
| user_id | FK users ON DELETE CASCADE | |
| role | ENUM('superadmin','netadmin','operator','readonly','customer_admin','customer_user') | |
| scope_type | ENUM('global','site','customer') | |
| site_id / customer_id | FK NULL, ON DELETE CASCADE | CHECK: passend zu `scope_type` genau eine bzw. keine gesetzt |
| source | ENUM('manual','entra_group') | `entra_group` wird von B beim Login synchronisiert |

`UNIQUE (user_id, role, scope_type, scope_key)` mit generierter Spalte `scope_key = COALESCE(site_id, customer_id, 0)`.
Zulässige Kombinationen (Service + Test): `superadmin` nur global; `netadmin`/`operator` global oder Standort; `readonly` global, Standort oder Kunde; `customer_*` nur Kunde. `type = 'staff'` ⇒ nur global/Standort, `type = 'customer'` ⇒ nur Kunde. Ein Kundenbenutzer kann Rollen bei mehreren Kunden haben (Reseller).

**`audit_log`** (nur INSERT)
| Spalte | Typ | Hinweis |
|---|---|---|
| id | BIGINT PK | |
| ts | DATETIME(3) | |
| actor_user_id, actor_label, actor_type, auth_method | | Label als Kopie, bleibt nach Benutzerlöschung lesbar |
| ip, request_id | | |
| action | VARCHAR(64) | z. B. `address.update`, `network.gateways.update` |
| entity_type, entity_id, entity_label | | Label z. B. `10.1.2.3` |
| customer_id, site_id | NULL | effektiver Mandant/Standort zum Zeitpunkt, für gefilterte Ansichten |
| diff | LONGTEXT, CHECK JSON_VALID | `{feld: [alt, neu]}`; bei Löschung vollständiger Snapshot |
| reason | VARCHAR(500) NULL | Pflicht bei Gateway-Änderungen |

Indizes: `(entity_type, entity_id, ts)`, `(customer_id, ts)`, `(actor_user_id, ts)`, `(ts)`. Der Eintrag wird in derselben Transaktion wie die Änderung geschrieben. Trigger `BEFORE UPDATE/DELETE` lehnen jede Änderung ab; zusätzlich erhält der App-DB-Benutzer auf dieser Tabelle nur `SELECT, INSERT` (→ B).

**`import_jobs`**: `user_id`, `type`, `status ENUM('validated','committed','failed','expired')`, `filename`, `stats`, `report` (JSON-Text), `payload` (geparste Zeilen bis zum Commit, danach geleert).

### 1.3 Prefix-Hierarchie und Überlappung

Zwei CIDR-Blöcke sind entweder disjunkt oder einer enthält den anderen. Daraus folgt:

- **Duplikat** verhindert der UNIQUE-Index.
- **Elternsuche ohne Bereichsscan:** Für einen Prefix der Länge L gibt es höchstens L mögliche Vorfahren (einer je kürzerer Länge). Diese werden in TS berechnet und per `WHERE (start, prefix_len) IN (…)` als Punktabfragen auf dem UNIQUE-Index geholt; Elternteil ist der Treffer mit der größten Länge. Dasselbe Verfahren beantwortet „welche Prefixe enthalten Adresse X“.
- **Nachfahren:** `start BETWEEN :start AND :end AND prefix_len > :len` – Bereichsscan auf `(vrf_id, family, start, …)`. Direkte Kinder über `parent_id`.

Regeln beim Anlegen von P: Vorfahr darf kein Netz sein (Netze sind Blätter). Liegen bestehende Prefixe innerhalb von P, muss P ein Container sein; sie werden auf P umgehängt. Beim Löschen eines Containers rücken die Kinder zum Großelternteil auf. Ein Netz ist nur löschbar, wenn es außer Gateways keine Adressen enthält und keinem Kunden zugewiesen ist. Dabei werden Einstellungen und Gateways als Snapshot ins Audit geschrieben und die Gateway-Zeilen entfernt; „Wiederherstellen“ prüft Überlappung neu, stellt Prefix und Einstellungen her und schlägt die Gateways aus dem Snapshot zur Bestätigung über „Netz bearbeiten“ vor.

Zuweisungen: Unter einem zugewiesenen Prefix gehört der gesamte Teilbaum demselben Kunden; verschachtelte Zuweisungen an andere Kunden werden abgelehnt. `effective_customer_id` wird beim Zuweisen/Entziehen per Bereichs-Update für den Teilbaum gesetzt, beim Anlegen/Umhängen vom Elternteil übernommen. Einzel-IP-Zuweisung ist nur in Netzen erlaubt, die keinem anderen Kunden gehören (geteilte Netze).

Dual-Stack: ein Netz hat genau eine Familie; IPv4- und IPv6-Netz desselben Segments sind über dasselbe VLAN verbunden.

### 1.4 Nebenläufigkeit

| Vorgang | Sperre (erste Anweisung der Transaktion) | Rückfallebene |
|---|---|---|
| Prefix anlegen, umhängen, löschen, teilen, zuteilen; Kundenzuweisung von Prefixen | `SELECT id FROM vrfs WHERE id = ? FOR UPDATE` | UNIQUE-Index |
| Adresse anlegen, zuteilen, freigeben, Bulk | `SELECT … FROM prefixes WHERE id = ? FOR UPDATE` (Netzzeile) | `UNIQUE (vrf_id, family, address)` |
| Netz bearbeiten | Netzzeile `FOR UPDATE` + `version`-Vergleich | Trigger ([§2.3](#23-schutz-von-netzeinstellungen-und-gateways)) |
| Adresse ändern | `UPDATE … WHERE id = ? AND version = ?` | |

Strukturänderungen pro VRF laufen damit seriell; bei den Schreibraten eines IPAM ist das unkritisch und macht die Überlappungsprüfung race-frei. Feste Sperrreihenfolge VRF → Netz → Adresse. Die Sperre wird vor dem ersten Lesen genommen, damit der InnoDB-Snapshot danach entsteht. Ein zentraler Helfer `withTx()` wiederholt bei Deadlock (1213) und Lock-Timeout bis zu dreimal. Annahme: eine schreibende MariaDB-Instanz (kein Galera-Multi-Primary).

---

## 2. Rechtemodell

### 2.1 Rollen und Scopes

| Rolle | Benutzertyp | Scope | Zweck |
|---|---|---|---|
| Superadmin (SA) | staff | global | alles inkl. interne Benutzer, Rollen, Systemeinstellungen |
| Netzadmin (NA) | staff | global oder Standort | Struktur: Prefixe/Netze anlegen, **Netz bearbeiten**, Gateways, VLANs |
| Operator (OP) | staff | global oder Standort | Tagesgeschäft: Adressen pflegen, Kunden zuweisen; keine Netzeinstellungen |
| Readonly (RO) | staff oder customer | global, Standort oder Kunde | nur lesen |
| Kunde-Admin (KA) | customer | Kunde | Adressen in eigenen Netzen pflegen, eigene Kundenbenutzer verwalten |
| Kunde-Benutzer (KB) | customer | Kunde | Adressen in eigenen Netzen pflegen |

Scope-Auflösung für ein Objekt: Standort = `site_id` des Prefix (Adressen erben vom Netz); Kunde = `effective_customer_id` des Netzes bzw. `customer_id` der Adresse. Standort-Scope: schreiben nur an Objekten des eigenen Standorts, lesen zusätzlich standortlose Container (Kontext). Objekte ohne Standort sind nur mit globalem Scope änderbar.

### 2.2 Rechte-Matrix

✅ erlaubt im eigenen Scope · 👁 nur lesen · ❌ nicht erlaubt · „eig.“ = nur Objekte des eigenen Mandanten

| # | Aktion | SA | NA | OP | RO | KA | KB |
|---|---|---|---|---|---|---|---|
| 1 | Standorte, VRFs, VLANs lesen | ✅ | ✅ | ✅ | 👁 | ❌¹ | ❌¹ |
| 2 | Standorte, VRFs anlegen/ändern/löschen | ✅ | ✅ nur global | ❌ | ❌ | ❌ | ❌ |
| 3 | VLANs pflegen | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ |
| 4 | Prefixe/Netze lesen | ✅ | ✅ | ✅ | 👁 | eig. | eig. |
| 5 | Prefix/Netz anlegen, umhängen, teilen, löschen, wiederherstellen | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ |
| 6 | **Netz bearbeiten** (Name, Beschreibung, Standort, VLAN, DNS, DHCP-Bereiche) | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ |
| 7 | **Gateways festlegen/ändern/entfernen** (nur innerhalb von #6, mit Begründung) | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ |
| 8 | Netzeinstellungen und Gateways ansehen | ✅ | ✅ | ✅ | 👁 | 👁 eig.² | 👁 eig.² |
| 9 | Adresse anlegen/ändern/freigeben (nicht Gateway) | ✅ | ✅ | ✅ | ❌ | eig. Netze³ | eig. Netze³ |
| 10 | Hostname/Beschreibung einer einzeln zugewiesenen IP ändern | ✅ | ✅ | ✅ | ❌ | eig. | eig. |
| 11 | Gateway-Adresse über die Adresspflege ändern, löschen oder vergeben | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| 12 | `staff_locked` setzen, interne Notizen | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ |
| 13 | Nächste freie IP suchen und belegen | ✅ | ✅ | ✅ | ❌ | eig. Netze | eig. Netze |
| 14 | Nächstes freies Netz suchen (Vorschau) | ✅ | ✅ | ✅ | 👁 | ❌ | ❌ |
| 15 | Netz aus Container zuteilen (legt Netz an) | ✅ | ✅ | ❌⁴ | ❌ | ❌ | ❌ |
| 16 | Netz ↔ Kunde zuweisen/entziehen | ✅ | ✅ | ✅⁴ | ❌ | ❌ | ❌ |
| 17 | Einzel-IP ↔ Kunde zuweisen/entziehen | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ |
| 18 | Kunden anlegen/ändern | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ |
| 19 | Kunden löschen | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ |
| 20 | Kundenbenutzer verwalten | ✅ | ✅ | ❌⁴ | ❌ | eig. Kunde⁵ | ❌ |
| 21 | Interne Benutzer und Rollen verwalten | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| 22 | Verlauf eines sichtbaren Objekts ansehen | ✅ | ✅ | ✅ | 👁 | eig.⁶ | eig.⁶ |
| 23 | Audit-Log gesamt durchsuchen | ✅ | ✅ | ❌ | 👁 | ❌ | ❌ |
| 24 | CSV-Export (nur sichtbare Daten) | ✅ | ✅ | ✅ | ✅ | eig. | eig. |
| 25 | CSV-Import Adressen | ✅ | ✅ | ✅ | ❌ | eig. Netze | ❌ |
| 26 | CSV-Import Prefixe/Netze (inkl. Gateways) | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ |
| 27 | Systemeinstellungen, Updater, VPN (→ B) | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |

¹ Kunden sehen nur Standortname und VLAN-ID an ihren eigenen Netzen.
² In eigenen Netzen vollständig; in geteilten Netzen, in denen sie nur Einzel-IPs haben: CIDR, Maske, Gateways, DNS – aber **keine fremden Adressen**.
³ Nur die Felder `hostname`, `description`, `mac`, `status` (`assigned`/`reserved`); nicht bei `staff_locked` oder Gateway; nicht innerhalb von DHCP-Bereichen.
⁴ Annahme, siehe [offene Fragen](#6-offene-fragen-und-annahmen) 2 und 4.
⁵ Nur Rollen KA/KB/RO beim eigenen Kunden.
⁶ Nur Einträge zu eigenen Objekten; interne Akteure erscheinen als „Betreiber“.

RO mit Scope „Kunde“ ist der lesende Kundenbenutzer und sieht nur Daten des eigenen Mandanten.

### 2.3 Schutz von Netzeinstellungen und Gateways

Gateways sind auf vier Ebenen geschützt; jede Ebene greift auch dann, wenn die darüberliegende vergessen wurde.

1. **Getrennter Vorgang.** Es gibt keine generische „Prefix ändern“-Funktion für Netze. Netzeinstellungen und Gateways schreibt ausschließlich `networkService.editNetwork()` (und `createNetwork()`), erreichbar nur über `PUT /api/v1/networks/{id}/settings` und die Server Action der Seite „Netz bearbeiten“. Erforderlich sind die Rechte `network.edit` und – sobald sich die Gateway-Liste ändert – `network.gateways`, dazu eine Begründung (Pflichtfeld, landet im Audit).
2. **Eingabeschemata je Vorgang.** Die Adress-Endpunkte verwenden strikte Zod-Schemata (`.strict()`), in denen `status = 'gateway'` und Netzfelder nicht vorkommen; unbekannte Felder führen zu 400, sie werden nicht stillschweigend ignoriert. Kunden und Betrieb haben unterschiedliche Schemata (Kunde: Fußnote ³).
3. **Regel im Adress-Service.** Jede Änderung, Löschung, Bulk-Aktion, jeder Import und jede Zuteilung lehnt Zeilen mit `status = 'gateway'` ab (409 `gateway_protected`) – unabhängig von der Rolle, auch für Superadmin. „Nächste freie IP“ überspringt Gateways und DHCP-Bereiche.
4. **Datenbank.** FK `network_gateways.ip_address_id … ON DELETE RESTRICT` verhindert das Löschen. Trigger auf `ip_addresses` und `network_gateways` (INSERT/UPDATE/DELETE) lehnen Schreibzugriffe auf Gateway-Zeilen ab, solange die Sitzungsvariable `@ipam_network_edit` nicht gesetzt ist. Nur `editNetwork()`/`createNetwork()` setzen sie innerhalb ihrer Transaktion und setzen sie im `finally` zurück. Das ist kein Schutz gegen böswilligen Code, sondern gegen Programmierfehler in künftigen Codepfaden.

Ablauf „Netz bearbeiten“ (eine Transaktion): Recht prüfen → Netzzeile sperren, `version` vergleichen → Zielzustand validieren (Regeln aus §1.2) → Gateway-Differenz bilden: entfernte Gateways werden zu `reserved` mit Vermerk „ehem. Gateway“ (Standard, verhindert sofortige Wiedervergabe) oder freigegeben; neue Gateways erzeugen eine Adresszeile `status = 'gateway'`. Ist die Zieladresse bereits belegt, bricht der Vorgang mit Konfliktliste ab; Übernahme nur nach ausdrücklicher Bestätigung pro Adresse und nie bei Adressen, die einem Kunden zugewiesen sind → DHCP-Bereiche und DNS ersetzen → Audit-Eintrag mit Vorher/Nachher und Begründung.

Optional (Schnittstelle zu B): erneute Anmeldung, wenn die letzte Authentifizierung älter als n Minuten ist.

### 2.4 Durchsetzung: zentraler Zugriffspfad

```
app/ (Seiten, Route Handlers, Server Actions)
  └─► server/services/*      jede öffentliche Funktion: (actor, …) → prüft Recht + Scope, schreibt Audit
        └─► server/repo/*    einzige Schicht mit DB-Zugriff; Lesefunktionen verlangen ein Visibility-Objekt
              └─► server/db  Drizzle-Client, Schema
```

- **`Actor`** entsteht nur in `authz/actor.ts` aus der Session (B liefert `userId`) plus `role_assignments`: `{ userId, type, grants: [{ role, scope }], authMethod, readOnlyToken, requestId, ip }`.
- **`can(actor, permission, { siteId, customerId })`** ist die einzige Rechteprüfung; die Zuordnung Rolle → Rechte ist eine Konstante in `authz/roles.ts`.
- **`Visibility`** ist ein Typ, den nur `authz/visibility.ts` aus einem `Actor` erzeugen kann. Jede lesende Repo-Funktion verlangt ihn und setzt daraus die Filterbedingung (Kunde: `effective_customer_id IN (…)` bzw. `ip.customer_id IN (…)`; Standort-Scope: `site_id IN (…) OR site_id IS NULL`). Ein ungefilterter Lesezugriff lässt sich damit nicht versehentlich schreiben. Systemkontexte (Migration, Jobs) verwenden `systemVisibility('grund')` – per Suche auffindbar und im Review prüfbar.
- **Nicht sichtbar ⇒ 404, sichtbar aber nicht erlaubt ⇒ 403.** So verrät die API fremden Mandanten nicht, dass ein Objekt existiert.
- **Ausgabe je Zielgruppe:** DTO-Mapper `toStaffDto` / `toCustomerDto`; interne Notizen, `staff_locked`-Gründe und fremde Kundendaten kommen im Kunden-DTO nicht vor.
- **Einstiegspunkte nur über Wrapper:** `withApi(permission, schema, handler)` für Route Handlers und `authedAction(permission, schema, handler)` für Server Actions. Server Actions sind öffentliche HTTP-Endpunkte: IDs und Mandant aus dem Client werden nie übernommen, sondern am geladenen Objekt neu geprüft. Seiten (RSC) laden Daten ebenfalls nur über Services. Prüfungen in Layouts dienen nur der Bedienführung.
- **Kein gemeinsamer Cache für Mandantendaten:** Datenseiten sind dynamisch; `use cache`/`unstable_cache` nur für mandantenunabhängige Daten oder mit Scope im Schlüssel.
- **Absicherung per Werkzeug:** `import 'server-only'` in `server/**`; dependency-cruiser-Regel in CI (`app/**` und `components/**` dürfen `server/db` und `server/repo` nicht importieren; `server/db` nur aus `server/repo`); statischer Test, dass jede `route.ts` und jede `'use server'`-Datei ausschließlich Wrapper-Ergebnisse exportiert.
- **Tests:** Die Matrix aus §2.2 liegt als Datentabelle vor und erzeugt je Zelle einen Integrationstest. Mandantentest: jede Service-Funktion wird mit einem Akteur von Kunde B gegen Objekte von Kunde A aufgerufen und muss 404 liefern. Gateway-Test: jede schreibende Adressfunktion gegen eine Gateway-Zeile, je Rolle.

---

## 3. Kernfunktionen

### 3.1 Nächstes freies Netz

Eingabe: Container C, gewünschte Länge L, Anzahl. Direkte Kinder nach `start` sortiert laden und Lücken durchlaufen: Kandidat = auf L ausgerichtete nächste Adresse ab Cursor; passt er vor das nächste Kind, ist er frei, sonst Cursor = Ende des Kindes + 1. Aufwand O(Kinder), Rechnung in `bigint`. Strategie „erste Lücke“ (Standard) oder „kleinste passende Lücke“ (weniger Fragmentierung). Vorschau ohne Sperre; „Zuteilen“ wiederholt die Suche unter VRF-Sperre und legt das Netz über `createNetwork()` an (also inkl. Einstellungen/Gateways, Rechte wie #5–#7). Dieselbe Routine liefert die Liste freier Blöcke für die Belegungsansicht.

### 3.2 Nächste freie IP

Nutzbarer Bereich: IPv4 bis /30 ohne Netz- und Broadcastadresse; /31, /32 vollständig; IPv6 ab `::1` (Subnet-Router-Anycast `::0` ausgespart), /127 und /128 vollständig. Belegte Zeilen des Netzes in Adressreihenfolge (Index `(prefix_id, address)`) und DHCP-Bereiche zusammenführen, erste Lücke nehmen. Aufwand O(belegte Adressen), auch bei IPv6 /64 unkritisch. „Belegen“ läuft unter Netzsperre; der UNIQUE-Index fängt den Rest.

### 3.3 Prefix aufteilen

`POST /prefixes/{id}/split { prefixLen, dryRun }`. Ein Container wird in gleich große Kinder geteilt. Ein Netz wird dabei zum Container; seine Adressen wandern in das jeweils passende neue Netz, die Gateway-Zeilen bleiben in dem Kind, das sie enthält, die übrigen Kinder haben zunächst kein Gateway. Adressen, die zur Netz-/Broadcastadresse eines Kindes würden, sind Konflikte: `dryRun` listet sie, ohne `dryRun` bricht der Vorgang ab. Obergrenze 1024 Kinder pro Vorgang – größere Räume (z. B. /48 → /64) werden nicht materialisiert, sondern bei Bedarf über „nächstes freies Netz“ zugeteilt.

### 3.4 Nutzungsstatistik

| Objekt | Kennzahl |
|---|---|
| IPv4-Netz | belegte Adressen + DHCP-Bereiche / nutzbare Adressen |
| IPv6-Netz | Anzahl belegter Adressen (Prozentwert ist bei /64 bedeutungslos) |
| Container | Summe der Größen direkter Kinder / eigene Größe; IPv6 als „n von m /64“ |
| Standort, Kunde, gesamt | aggregiert über Netze, getrennt nach Familie |

Berechnung bei Abruf: eine gruppierte Zählung je Listenseite, Größen in `bigint`. Dashboard-Werte werden kurz gecacht (Schlüssel inkl. Scope). Später optional: tägliche Tabelle `usage_snapshots` für Verlaufsgrafiken.

### 3.5 Suche

Ein Suchfeld, die Eingabe wird klassifiziert: IP-Adresse → Adresszeile plus enthaltende Prefixe (Kandidatenverfahren aus §1.3); CIDR → exakter Prefix plus enthaltene; Zahl → VLAN-ID, Kundennummer; sonst Text → Hostname, Beschreibung, Netzname, Kundenname, MAC (`LIKE 'x%'` auf Indizes, ansonsten `LIKE '%x%'` mit Limit). Alle Treffer laufen durch dieselben Repos und damit durch den Sichtbarkeitsfilter.

### 3.6 Import/Export (CSV)

- **Export:** Prefixe, Adressen, Kunden, Zuweisungshistorie; gestreamt, nach aktuellem Filter und Sichtbarkeit. UTF-8 mit BOM, Trennzeichen wählbar (`;` für deutsches Excel). Zellen, die mit `=`, `+`, `-`, `@` beginnen, werden entschärft (CSV-Injection).
- **Import in zwei Schritten:** Hochladen → Validierung als Probelauf mit Bericht je Zeile (ok / Fehler / Konflikt) → ausdrückliches Übernehmen in einer Transaktion (alles oder nichts; wahlweise fehlerhafte Zeilen überspringen). Grenzen: 5 MB, 10 000 Zeilen.
- Adressimport geht durch den Adress-Service (Gateways und `staff_locked` bleiben geschützt, Kunden nur in eigenen Netzen). Prefiximport mit Gateway-Spalten ist fachlich „Netz bearbeiten“ und verlangt dieselben Rechte.

### 3.7 REST-API `/api/v1`

JSON; Authentifizierung per Session-Cookie oder Bearer-Token (B), beide ergeben einen `Actor`. Fehler als `application/problem+json`. Listen mit Keyset-Paginierung (`cursor`, `limit`). Schreibzugriffe auf versionierte Objekte mit `If-Match`. OpenAPI wird aus den Zod-Schemata erzeugt. Das Kundenportal nutzt dieselben Endpunkte; es gibt keine zweite API.

| Bereich | Endpunkte |
|---|---|
| Stammdaten | `GET, POST /sites` · `GET, PATCH, DELETE /sites/{id}` · analog `/vrfs`, `/vlans`, `/customers` |
| Prefixe | `GET /prefixes?vrf&site&family&parent&kind&customer&q&contains&within` · `POST /prefixes` (Container) · `GET, PATCH, DELETE /prefixes/{id}` (PATCH nur Container-Metadaten) · `POST /prefixes/{id}/restore` · `GET /prefixes/{id}/children` · `GET /prefixes/{id}/free` · `GET /prefixes/{id}/next-free?prefixLen&count` · `POST /prefixes/{id}/allocate` · `POST /prefixes/{id}/split` · `GET /prefixes/{id}/usage` |
| Netze | `POST /networks` (Netz inkl. Einstellungen und Gateways) · `GET /networks/{id}` (Prefix + Einstellungen + Gateways + DHCP-Bereiche) · **`PUT /networks/{id}/settings`** („Netz bearbeiten“, vollständiger Zielzustand + `reason`) |
| Adressen | `GET, POST /networks/{id}/addresses` · `GET /networks/{id}/addresses/next-free?count` · `POST /networks/{id}/addresses/allocate` · `GET /addresses?q&customer&status&site` · `GET, PATCH, DELETE /addresses/{id}` · `POST /addresses/bulk` |
| Zuweisungen | `PUT, DELETE /prefixes/{id}/assignment` · `PUT, DELETE /addresses/{id}/assignment` · `GET /customers/{id}/assignments` · `GET /assignments/history?ip&at` |
| Suche, Statistik | `GET /search?q` · `GET /stats/overview` · `GET /stats/sites/{id}` · `GET /stats/customers/{id}` |
| Import/Export | `GET /export/{prefixes,addresses,customers,assignments}.csv` · `POST /import/{addresses,prefixes}` · `GET /import/{jobId}` · `POST /import/{jobId}/commit` |
| Audit | `GET /audit?entity&actor&from&to` · `GET /{prefixes,addresses,customers}/{id}/history` |
| Benutzer | `GET, POST /users` · `GET, PATCH /users/{id}` · `PUT /users/{id}/roles` · `GET /me` (Akteur, Rollen, Fähigkeiten) |
| Meta | `GET /openapi.json` |

---

## 4. Frontend-Grobstruktur

### 4.1 Routen

```
src/app/
  (auth)/login …                         → Planer B
  (staff)/layout.tsx                     Seitenleiste, globale Suche, nur Benutzertyp staff
    page.tsx                             Dashboard: Auslastung, letzte Änderungen
    sites/  sites/[id]/                  Reiter: Übersicht · Netze · VLANs · VPN (Slot für B)
    vrfs/   vlans/
    prefixes/                            Baum mit Filter VRF/Standort/Familie, Kinder werden nachgeladen
    prefixes/[id]/                       Container: Kinder, freie Blöcke, „Nächstes freies Netz“, „Aufteilen“
    networks/new/                        Netz anlegen (gleiches Formular wie „Netz bearbeiten“)
    networks/[id]/                       ADRESSEN PFLEGEN
    networks/[id]/edit/                  NETZ BEARBEITEN (eigene Seite, eigene Server Action)
    customers/  customers/[id]/          Reiter: Netze · Einzel-IPs · Benutzer · Historie
    search/  import/  export/  audit/  trash/
    admin/users/  admin/settings/        admin/update/, admin/vpn/ → Planer B
  (portal)/portal/layout.tsx             reduzierte Navigation, nur Benutzertyp customer
    page.tsx                             Meine Netze, meine Einzel-IPs, Auslastung
    networks/  networks/[id]/            Adressen pflegen; Einstellungen nur lesbar
    addresses/                           einzeln zugewiesene IPs
    users/                               nur Kunde-Admin
    history/  export/
  api/v1/…                               Route Handlers
```

Staff- und Portal-Baum sind getrennte Route Groups mit eigenen Layouts. Das Portal enthält keine Verwaltungsseiten, auch nicht ausgeblendet. Lesen: Server Components rufen Services direkt auf. Schreiben: Server Actions (dünn, über `authedAction`) rufen dieselben Services wie die REST-API.

### 4.2 „Adressen pflegen“ und „Netz bearbeiten“

**`/networks/[id]` – Adressen pflegen** (Tagesgeschäft, auch Grundlage der Portalansicht)
- Kopfkarte „Netzeinstellungen“, **nur lesbar**: CIDR, Maske, VLAN, Standort, DNS, DHCP-Bereiche, Gateways mit Rollen-Badge und Schloss-Symbol. Der Knopf „Netz bearbeiten“ erscheint nur mit Recht #6 und führt auf die eigene Seite.
- Adresstabelle: belegte Zeilen; zusammenhängende freie Abschnitte als eine Zeile „frei: .10–.49 (40)“ mit „Vergeben“; DHCP-Bereiche als Band; Gateway-Zeilen mit Schloss und ohne Zeilenaktionen. Inline-Bearbeitung von Hostname/Beschreibung, Seitenleiste für Details und Verlauf, Mehrfachauswahl, „Nächste freie IP“.
- IPv4-Netze bis /22 zusätzlich als Rasteransicht; IPv6 nur als Liste.

**`/networks/[id]/edit` – Netz bearbeiten** (nur SA/NA)
- Abschnitte: Basis (Name, Beschreibung, Standort, VLAN) · Gateways (Listeneditor: Adresse, Rolle, Gruppe, Priorität, Gerät, Standardroute) · DNS · DHCP-Bereiche.
- Vor dem Speichern eine Prüfseite mit Differenz („Gateway 10.0.0.1 primary → entfällt; neu: 10.0.0.254 vrrp_vip“), Konfliktliste und Pflichtfeld Begründung. Gateway-Änderungen sind farblich hervorgehoben.
- Die Seite verwendet ausschließlich `editNetworkAction`; die Adresspflege-Seite importiert diese Action nicht.

**Portal:** Dieselben Komponenten (`AddressTable`, `NetworkSettingsCard`) erhalten vom Server ein `capabilities`-Objekt (z. B. `canEditAddress`, `editableFields`). Die Einstellungs-Karte hat dort keinen Bearbeiten-Knopf; in geteilten Netzen zeigt die Tabelle nur die eigenen Adressen.

### 4.3 UI-Bibliothek

**shadcn/ui** (Radix-Primitiven, Tailwind v4): Komponenten liegen als Quelltext im Repo (keine Laufzeitabhängigkeit von einem UI-Paket, wichtig für Updater und reproduzierbare Builds), zugänglich, sehr gute Vorlagen für Datentabellen und Formulare. Dazu **TanStack Table** (+ Virtual für lange Adresslisten), **react-hook-form + Zod** (dieselben Schemata wie am Server), **next-intl** (Deutsch als Standard, Englisch vorbereitet), **Recharts** für Auslastung, **lucide** für Symbole. Hell-/Dunkelmodus über CSS-Variablen.

---

## 5. Repo-Struktur und Arbeitspakete

### 5.1 Struktur

Ein Next.js-Projekt, kein Monorepo (einfacher Docker-Build, ein Artefakt).

```
src/
  app/                      siehe §4.1
  components/ui/            shadcn-Komponenten
  components/ipam/          AddressTable, PrefixTree, NetworkSettingsCard, IpInput, UsageBar …
  lib/ip/                   reine IP-Mathematik (bigint), ohne Server-Abhängigkeit
  server/
    contracts/              DTO-Typen, Zod-Schemata, Service-Signaturen (gemeinsamer Vertrag)
    db/                     schema/*.ts, client.ts, migrate.ts, seed.ts
    repo/                   prefixRepo, addressRepo, networkRepo, customerRepo, …
    services/               prefix, network, address, assignment, customer, site, user, search, stats
    authz/                  permissions.ts, roles.ts, actor.ts, can.ts, visibility.ts
    audit/                  record.ts, diff.ts, query.ts
    http/                   withApi, authedAction, problem, pagination, openapi
    csv/                    import, export
  i18n/messages/{de,en}/    eine Datei je Bereich (vermeidet Merge-Konflikte)
drizzle/                    SQL-Migrationen (inkl. Trigger)
tests/integration/          gegen echte MariaDB (Testcontainer), inkl. Nebenläufigkeitstests
tests/e2e/                  Playwright
docs/plan/
```

Tests: Vitest für Unit (bei den Dateien) und Integration (echte MariaDB, eigene Datenbank je Testdatei); Playwright für Abläufe je Rolle.

### 5.2 Arbeitspakete

Jedes Paket besitzt eigene Verzeichnisse. Geteilte Dateien (`server/contracts`, `server/db/schema`, `authz/permissions.ts`, Navigation) gehören AP-00; Änderungen daran laufen über den Koordinator. Service-Pakete liefern jeweils Service + Repo + Route Handlers + Server Actions + Integrationstests (vertikale Schnitte), UI-Pakete arbeiten gegen die Verträge und bis zur Fertigstellung der Services gegen Mock-Implementierungen.

| AP | Inhalt | Besitzt | Abhängig von |
|---|---|---|---|
| **00 Fundament** (allein, zuerst) | Scaffold (Next.js, TS strict, ESLint, dependency-cruiser), Dev-Compose mit MariaDB, Drizzle + Migrationsläufer, **vollständiges Schema aus §1** inkl. Trigger, Verträge (`contracts/`, `Actor`, Rechte-Namen, Fehlerklassen, Signaturen von `lib/ip`), Testgerüst mit Factories, CI | Projektwurzel, `server/db`, `server/contracts`, `drizzle/` | – |
| 01 IP-Bibliothek | Parsen, Formatieren, `bigint`↔`BINARY(16)`, Maske, Enthaltensein, Kandidaten-Vorfahren, Ausrichten, Lückensuche, Teilen; Property-Tests | `lib/ip` | 00 |
| 02 Authz-Kern | Rollen → Rechte, `can()`, `Actor`-Aufbau, `Visibility`, `withApi`, `authedAction`, Matrix-Testgenerator; Session-Attrappe bis B liefert | `server/authz`, `server/http` | 00 |
| 03 Audit | `record()`, Differenzbildung, Abfrage-Service, `/audit`, Objektverlauf, Sichtfilter für Kunden | `server/audit` | 00 |
| 04 Stammdaten | Standorte, VRFs, VLANs, Kunden: Service, API, Soft-Delete | `services/{site,vrf,vlan,customer}` | 00, 02, 03 |
| 05 UI-Grundlage | shadcn-Einrichtung, Staff- und Portal-Layout, Navigation, Datentabelle, Formularmuster, `IpInput`, i18n, Fehler-/Leerzustände | `components/ui`, Layouts, `i18n` | 00 |
| 06 Benutzer und Rollen | Benutzer-/Rollen-Service mit Kombinationsregeln, API, Seiten `admin/users` und `portal/users` | `services/user`, zugehörige Seiten | 00, 02, 03, 05; Abstimmung mit B |
| 07 Prefix-Service | Hierarchie, Überlappung, Anlegen/Umhängen/Löschen/Wiederherstellen, freie Blöcke, nächstes freies Netz, Zuteilen, Aufteilen, Sperren; Nebenläufigkeitstests | `services/prefix`, `repo/prefixRepo` | 01, 02, 03 |
| 08 Netz bearbeiten | `createNetwork`/`editNetwork`, Gateways, DNS, DHCP-Bereiche, Trigger-Kontext, Gateway-Schutztests | `services/network`, `repo/networkRepo` | 01, 02, 03 |
| 09 Adress-Service | CRUD, Bulk, nächste freie IP, Statusregeln, Schemata und DTOs je Zielgruppe | `services/address`, `repo/addressRepo` | 01, 02, 03 |
| 10 Zuweisungen | Netz↔Kunde, IP↔Kunde, `effective_customer_id`, `assignment_history`, Historienabfrage, Mandantentests | `services/assignment` | 01, 02, 03 |
| 11 UI Prefixe | Baum, Container-Seite, Dialoge „Nächstes freies Netz“/„Aufteilen“, Papierkorb | `(staff)/prefixes`, `trash` | 05; 07 |
| 12 UI Netz | „Adressen pflegen“ und „Netz bearbeiten“, `AddressTable`, `NetworkSettingsCard`, Rasteransicht | `(staff)/networks`, `components/ipam` | 05; 08, 09 |
| 13 UI Stammdaten | Standorte, VRFs, VLANs, Kunden inkl. Zuweisungsdialoge | `(staff)/{sites,vrfs,vlans,customers}` | 05; 04, 10 |
| 14 Kundenportal | Portal-Seiten auf Basis der Komponenten aus 12 | `(portal)` | 05, 12 (Komponenten); 09, 10 |
| 15 Suche und Statistik | Such-Service, Statistik-Service, Dashboard, `UsageBar` | `services/{search,stats}`, Dashboard | 07, 09; 05 |
| 16 Import/Export | CSV-Export, zweistufiger Import, Seiten | `server/csv`, `(staff)/{import,export}` | 07, 08, 09; 05 |
| 17 Abnahme | Playwright-Abläufe je Rolle, Sicherheitssuite (Mandantentrennung, Gateway-Schutz, Missbrauch von Server Actions), Demodaten, OpenAPI-Zusammenführung | `tests/e2e`, Seed | alle |

Reihenfolge:

```
Welle 0 (1 Agent):    00
Welle 1 (6 Agenten):  01 · 02 · 03 · 05 · [04, 06 starten, sobald 02/03 stehen]
Welle 2 (12 Agenten): 04 · 06 · 07 · 08 · 09 · 10 · 11 · 12 · 13 · 14 · 15 · 16   (UI zunächst gegen Mocks)
Welle 3:              17 + Integration der UI-Pakete gegen die echten Services
```

Kopplungen innerhalb von Welle 2 sind über Verträge aus AP-00 entschärft: 08 schreibt Gateway-Adresszeilen über eine in AP-00 festgelegte interne Repo-Funktion von 09; 10 liest Prefixe über `prefixRepo` von 07; 14 verwendet Komponenten von 12 und beginnt deshalb mit den Seitenrahmen und Datenladern.

---

## 6. Offene Fragen und Annahmen

| # | Frage | Annahme bis zur Klärung |
|---|---|---|
| 1 | Kommen dieselben Adressbereiche (z. B. `192.168.1.0/24`) mehrfach vor – je Standort oder je Kunde? | Nein: ein Standard-VRF, in dem alles eindeutig ist. Überlappende Räume werden als zusätzliche VRFs angelegt. |
| 2 | Darf der Operator Netze und Einzel-IPs Kunden zuweisen und Kunden anlegen? Soll er neue Kundennetze aus einem Pool zuteilen können? | Zuweisen und Kunden anlegen: ja. Neue Netze anlegen: nein, da dabei Gateways festgelegt werden. Falls gewünscht, als Erweiterung „Netzvorlage am Container“ (Admin legt Gateway-Regel fest, Operator teilt ohne Wahlmöglichkeit zu). |
| 3 | Dürfen Kunden einen zugewiesenen Prefix selbst in Subnetze teilen? | Nein, Kunden pflegen nur Adressen. |
| 4 | Wer verwaltet Kundenbenutzer – Kunde-Admin selbst, Netzadmin, auch Operator? Melden sich Kunden ebenfalls per M365 (eigene Tenants) an? | Kunde-Admin und Netzadmin/Superadmin; Operator nicht. Anmeldeweg der Kunden klärt B. |
| 5 | Was sehen Kunden an ihren Netzen? | Gateways, Maske, DNS, DHCP-Bereiche, VLAN-ID und Standortname lesend; keine internen Notizen. |
| 6 | Sehen standortgebundene Mitarbeiter alle Standorte lesend oder nur ihre? | Nur eigene Standorte plus standortlose Container. |
| 7 | Muss jedes Netz mindestens ein Gateway haben? Soll eine Gateway-Änderung eine erneute Anmeldung erfordern? | 0..n Gateways mit Warnhinweis bei 0 (Transfer-/Layer-2-Netze); Begründung Pflicht, erneute Anmeldung optional. |
| 8 | Gibt es Bestandsdaten (Excel, phpIPAM, NetBox) und welche Größenordnung (Netze, Adressen, Kunden)? | Übernahme per CSV-Import; Auslegung auf einige 10 000 Prefixe und einige 100 000 Adresszeilen. |
| 9 | Gewünscht: DNS-/DHCP-Anbindung, Ping-/Scan-Erkennung, Geräte/Racks, eigene Felder/Tags, frei definierbare Rollen? | Nicht in v1; das Modell lässt alles nachrüsten. |
| 10 | Sprache der Oberfläche? | Deutsch, Englisch vorbereitet. |
| 11 | Aufbewahrung von Audit-Log und Zuweisungshistorie; Umgang mit gelöschten Kunden (DSGVO)? | Unbegrenzt, Löschlauf konfigurierbar; Kunden werden nur soft-gelöscht. |
| 12 | Soll ein Kundenbenutzer mehrere Kunden betreuen können (Reseller)? | Vom Modell unterstützt; in der Oberfläche v1 ein Kundenumschalter. |

Weitere Annahmen: eine schreibende MariaDB-Instanz; Netze sind Blätter (kein Subnetz unterhalb eines Netzes); gelöschte Adressen werden nicht wiederhergestellt, ihr Zustand steht im Audit; keine eigenen Felder in v1.

---

## 7. Schnittstellen zu Plan B

| Thema | A liefert | B liefert |
|---|---|---|
| Benutzer | Tabellen `users` (Kernspalten), `role_assignments`; `loadActor(userId)` | Identitäten (lokal/Entra), Passwörter, Sessions, MFA, API-Tokens; `requireSession()` → `userId`, `authMethod` |
| Entra-Gruppen | `role_assignments.source = 'entra_group'`, Kombinationsregeln als Funktion | Abgleich Gruppe → Rolle/Scope beim Login |
| Kundenstatus | `customers.status = 'suspended'` | Login-Sperre für Benutzer dieses Kunden |
| Erneute Anmeldung | Aufruf in `editNetwork` bei Gateway-Änderung | `requireRecentAuth(minuten)` |
| Migrationen | `node migrate.js` (idempotent, `GET_LOCK('ipam_migrate')` gegen parallele Replikas, Exit-Code); Regel: Migrationen abwärtskompatibel in zwei Schritten (erweitern, später entfernen), da DDL in MariaDB nicht transaktional ist | Aufruf im Updater/Entrypoint, DB-Backup davor, Rollback |
| DB-Rechte | Liste der Tabellen und Trigger | App-Benutzer mit `SELECT, INSERT` auf `audit_log`; eigener Migrationsbenutzer |
| Audit | `audit.record()` | Einträge für Login, Updater, VPN |
| Standorte/VPN | `sites.id`; Reiter-Slot `sites/[id]/vpn`; `prefixService.allocate()` für Transfernetze | VPN-Tabellen mit `site_id`, optional `prefix_id` |
| Erststart | Seed: Standard-VRF | erster Superadmin über `setup.sh` |
| HTTP | Wrapper `withApi`/`authedAction` | CSRF, Rate-Limit, Security-Header, Health-Endpunkt inkl. Schemaversion |
