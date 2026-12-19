# Zorma IPAM – Gesamtplan

Stand: 2026-12-19 · Status: **freigegeben** (Entscheidungen siehe §5)

Detailpläne:
- [A – Kern, Datenmodell, Rechte](A-kern-datenmodell-rechte.md)
- [B – Auth, VPN, Deployment, Updater](B-auth-vpn-deployment.md)

Dieses Dokument fasst beide Pläne zusammen, löst die Widersprüche an ihren Schnittstellen auf und legt die Umsetzung mit 12 Agenten fest. Wo es von A oder B abweicht, gilt dieses Dokument.

---

## 1. Was gebaut wird

| Bereich | Umfang v1 |
|---|---|
| Standorte, VLANs | Stammdaten. **Keine VRFs:** jede IP und jedes Netz existiert systemweit genau einmal. |
| Prefix-Hierarchie | Container und Netze für IPv4 und IPv6. Überlappungsprüfung, nächstes freies Netz, Aufteilen, Papierkorb. |
| Netze | Netzeinstellungen: VLAN, DNS, DHCP-Bereiche sowie **0..n Gateways** mit Rolle (primary, VRRP-/HSRP-VIP, Router), Gruppe und Priorität. Änderungen nur über den eigenen Vorgang **„Netz bearbeiten“**, mit Differenzansicht und Pflichtbegründung. |
| IP-Adressen | Status: reserviert, vergeben, Gateway, DHCP. „Frei“ wird immer berechnet und nie gespeichert. Nächste freie IP, Bulk-Pflege, Rasteransicht für IPv4. |
| Kunden | Netze und Einzel-IPs zuweisen, mit Zuweisungshistorie. Kundenportal mit eigenen Logins: Kunden pflegen **ihre Adressen**, Netzeinstellungen und Gateways sehen sie nur lesend. |
| Rechte | 6 feste Rollen mit Scope global, Standort oder Kunde. Gateways sind vierfach geschützt: eigener Vorgang, Eingabeschema, Service-Regel, DB-Trigger/FK. |
| Login | Lokale Konten sind immer verfügbar. **Entra ID (M365) ist optional** und kann jederzeit aktiviert oder abgeschaltet werden; nur der eigene Tenant. Beides läuft gleichzeitig, mit eigenen DB-Sessions.<br>Das **Erst-Konto ist ein lokaler Superadmin**.<br>Lokale Konten: Einladung, Passwort-Reset, **TOTP-2FA optional** (keine Pflicht).<br>Dazu API-Tokens und Re-Auth für kritische Aktionen. |
| VPN | **Nur Dokumentation** von Site-to-Site-Tunneln. Transfernetze werden automatisch aus einem Pool vergeben, Überschneidungen zwischen Standorten erkannt. Konfig-Erzeugung und Agenten sind nicht Teil des Projekts. |
| Weitere Funktionen | Suche, Statistik/Dashboard, CSV-Export und einfacher CSV-Import (keine Altdatenübernahme nötig, niedrige Priorität), Audit-Log, REST-API `/api/v1` mit OpenAPI. |
| Betrieb | Docker Stack (Swarm) mit Caddy, App, MariaDB, Updater und Backup.<br>Update-Wege: **`setup.sh`** (Installation und Update) und **Web-Updater**. Beide nutzen dieselbe Logik (`ipamctl`).<br>Ablauf: signierte Releases, Backup, Migration, Rolling Update, automatisches Rollback. |

## 2. Stack (verbindlich)

- **App:** Next.js (App Router, TypeScript strict, `output: standalone`). UI, Server Actions und REST-API laufen in einem Prozess.
- **DB:** MariaDB LTS mit Drizzle ORM und `mysql2`. Migrationen sind SQL-Dateien unter `drizzle/` und laufen über `scripts/migrate.mjs` mit `GET_LOCK`.
- **IP-Speicherung:** `BINARY(16)` für Start und Ende, dazu `family`, `prefix_len` und eine kanonische Textspalte. Die Arithmetik läuft über `bigint`, geparst wird mit `ipaddr.js`.
- **UI:** shadcn/ui (Tailwind v4), TanStack Table/Virtual, react-hook-form und Zod, next-intl (DE, EN vorbereitet), Recharts, lucide.
- **Auth:** eigene DB-Sessions statt Auth.js, OIDC über `openid-client`, Passwörter mit Argon2id, TOTP mit `otplib`.
- **Tests:** Vitest (Unit, Integration gegen echte MariaDB über Testcontainers), Playwright (E2E je Rolle), `bats` für `setup.sh`.
- **Deployment:** Docker Swarm, Single-Node als Standard. **Open Source:** Images öffentlich auf GHCR (`ghcr.io/getzorma/ipam-*`), CI über GitHub Actions (`getZorma/ipam`). Keine Offline-Installation.
- **Mail:** SMTP mit wählbarer Verschlüsselung (`SMTP_SECURITY = none | starttls | tls`).
- **Paketverwaltung:** pnpm-Workspace. Die Next-App liegt im Root, dazu kommen `updater/` (ipamctl und Updater-Service) und `packages/updater-contract/` (gemeinsame Zod-Schemata).

## 3. Aufgelöste Schnittstellen zwischen A und B

| Thema | Entscheidung |
|---|---|
| Rollen-Tabelle | Es gilt A: `role_assignments (user_id, role, scope_type, scope_id, source)` mit `source ∈ manual, entra_group, entra_app_role`. Bs `roles`/`user_roles` entfallen. `entra_role_mappings.role` verweist auf den Rollennamen statt auf `role_id`. |
| `users` | Eine gemeinsame Tabelle mit den Spalten aus B §1.9; `customer_id NULL` bedeutet Betreiber. AP-00 legt sie vollständig an. |
| 2FA pro Kunde | `customers.require_2fa BOOL` wird in As Kundentabelle ergänzt. |
| Auth-Kontext | B liefert `getAuthContext()`, A baut daraus `loadActor()` und `Actor`. **Ein** Wrapper-Paar `withApi` / `authedAction` unter `src/server/http/`: Session, CSRF und Rate-Limit kommen von B, Rechte und Sichtbarkeit von A. Die Signaturen stehen in AP-00 fest. |
| Re-Auth | `requireRecentAuth(min)` (B) ist Pflicht bei Gateway-Änderungen in „Netz bearbeiten“ (≤ 15 min) und beim Web-Updater (≤ 5 min). |
| Migration | Die Datei heißt `scripts/migrate.mjs`. In Produktion migriert nur der Updater-Job, die App nie beim Start. Migrationen folgen der Expand/Contract-Regel, ein CI-Lint prüft sie. |
| Audit | Eine Tabelle `audit_log`; das Schema stammt von A, die Felder `ip` und `actor_type` von B werden ergänzt. Der App-DB-Benutzer darf dort nur INSERT und SELECT. |
| VRFs | Entfallen. Eindeutigkeit global: `UNIQUE (family, start, prefix_len, live)` auf `prefixes`, `UNIQUE (address, live)` auf Adressen. Sperrobjekt für Strukturänderungen ist eine Zeile je Adressfamilie in `address_spaces` (statt VRF-Zeile). |
| Entra optional | Ohne Entra-Konfiguration zeigt die Login-Seite nur den lokalen Login; `setup.sh` fragt Entra nur optional ab, Konfiguration auch später unter `/admin/auth`. Mindestens ein lokaler Superadmin bleibt immer erhalten (Notfallzugang). |
| 2FA | Für alle optional. Admins können 2FA pro Kunde oder für Betreiber-Konten **optional erzwingen** (Standard: aus). |
| VPN | Die VPN-Tabellen bekommen `site_id`, Transfernetze sind Prefixe mit `kind='network'` und der Rolle `transfer`. Die Vergabe läuft über `prefixService.allocate()`. |
| Erststart | Das Seed legt die Adressräume an. `setup.sh` legt den ersten Superadmin als **lokales Konto** an (Passwort-Abfrage oder Einmal-Link). |

## 4. Umsetzung mit 12 Agenten

Jeder Agent arbeitet in einem eigenen Git-Worktree auf einem eigenen Branch. Geteilte Dateien wie Verträge, DB-Schema, Rechte-Namen und Navigation gehören dem Fundament-Paket; Änderungen daran laufen über mich als Koordinator. Ich merge die Branches nach `main` und lasse Tests und Integration laufen.

### Welle 0 – Fundament (1 Agent, allein)

| Agent | Pakete |
|---|---|
| **Fable 5.2 #1** | **AP-00:** Scaffold (Next.js, pnpm-Workspace, ESLint, dependency-cruiser), `compose.dev.yml` (MariaDB, Mailpit, Mock-OIDC), Drizzle und `migrate.mjs`.<br>Das **vollständige Schema** aus A §1 und B §1.9/§2.2, inklusive Trigger.<br>Alle Verträge: `contracts/`, `Actor`, Rechte-Namen, Fehlerklassen, Wrapper-Signaturen, Signaturen von `lib/ip`, Zod-Schemata für die Updater-API und das Manifest, CLI-Vertrag für `ipamctl`.<br>Dazu Test-Factories und CI-Grundgerüst. |

### Welle 1+2 – parallel (12 Agenten)

| Agent | Pakete (in Reihenfolge) | Warum hier |
|---|---|---|
| **Fable 5.2 #1** | A07 Prefix-Service → A08 Netz bearbeiten und Gateway-Schutz | Hierarchie, Sperren und Gateway-Schutz sind der heikelste Kern. |
| **Fable 5.2 #2** | A02 Authz-Kern und B1 Auth-Kern (Sessions, CSRF, Wrapper, Login-Seite) → später A17/B9 Sicherheits- und Abnahme-Suite | Sicherheitskern; Mandantentrennung aus einer Hand. |
| **Opus 5.5 #1** | A01 IP-Bibliothek (Property-Tests) → A09 Adress-Service | Präzise Arithmetik, IPv6 |
| **Opus 5.5 #2** | A03 Audit → A10 Zuweisungen und Mandantenfilter (`effective_customer_id`) | |
| **Opus 5.5 #3** | B2 Entra/SSO → B3 Konto-Lifecycle (Mail, Einladung, Reset, TOTP, API-Tokens, Step-up) | |
| **Opus 5.5 #4** | B6 `ipamctl` und Updater-Service (Manifest-Verifikation, Journal, Backup/Restore, Rollback, HMAC-API) | Sicherheitskritisch, Docker-Socket |
| **Opus 5.5 #5** | B4 VPN-Modul → A15 Suche und Statistik | |
| **Sonnet 5.5 #1** | A05 UI-Grundlage (Layouts Staff/Portal, Tabellen, Formulare, `IpInput`, i18n) → A11 UI Prefixe | |
| **Sonnet 5.5 #2** | A12 UI Netz („Adressen pflegen“, „Netz bearbeiten“) → A14 Kundenportal | |
| **Sonnet 5.5 #3** | A04 Stammdaten-Service → A13 UI Stammdaten → A06 Benutzer und Rollen (Admin und Portal) | |
| **Sonnet 5.5 #4** | B5 Dockerfiles, `stack.yml`, Caddy, Health-Endpunkte → B7 `setup.sh` (mit `bats`) | |
| **Sonnet 5.5 #5** | A16 CSV-Import/-Export → B8 Web-Updater-UI (SSE-Fortschritt) → B9 Workflows für CI und Release | |

Die UI-Pakete arbeiten zunächst gegen Mocks der Verträge und werden in Welle 3 gegen die echten Services verdrahtet.

### Welle 3 – Integration und Abnahme

- **Fable #2:**
  - Playwright-Abläufe je Rolle.
  - Sicherheits-Suite: Mandantentrennung, Gateway-Schutz, Missbrauch von Server Actions, Updater-Whitelist.
  - Upgrade-Test N-1 → N.
- **Fable #1:** Verdrahtung der UI, Demodaten, OpenAPI-Zusammenführung, Installationsdoku.
- **Ich:** End-to-end-Test auf einem frischen Single-Node-Swarm mit `setup.sh install`, danach `update`.

**Definition of Done je Paket:** Typecheck, Lint und Tests grün; Rechte serverseitig geprüft und mit Matrix-Tests abgedeckt; keine Änderungen außerhalb des eigenen Dateibereichs ohne Absprache.

## 5. Entscheidungen des Nutzers (2026-12-19)

| # | Thema | Entscheidung |
|---|---|---|
| 1 | VPN | Nur Dokumentation |
| 2 | Entra | Nur eigener Tenant; **M365 ist grundsätzlich optional** |
| 3 | 2FA | Keine Pflicht |
| 4 | Operator | Darf Netze/IPs Kunden zuweisen, aber keine Netze anlegen |
| 5 | Subnetze | Kunden dürfen nicht selbst aufteilen |
| 6 | Doppelte Netze | Jede IP und jedes Netz existiert nur einmal → keine VRFs |
| 7 | Updates | Read-only-Fenster ist in Ordnung |
| 8 | Images | Öffentlich, Open Source |
| 9 | SMTP | Vorhanden; SSL/TLS optional |
| 10 | Altdaten | Keine |
| 11 | Erst-Konto | Lokales Konto |
| 12 | Lizenz | **AGPL-3.0-or-later** (Änderungen müssen veröffentlicht werden, sobald die Software weitergegeben oder als Netzwerkdienst für Dritte betrieben wird) |
