# Plan B – Authentifizierung, Standort-VPN, Deployment & Updater

Status: Entwurf (nur Planung, kein Code) · Geltungsbereich: Auth, VPN-Modul, Docker-Stack, `setup.sh`, Web-Updater, Security/CI.
Kern-Datenmodell, Rollen/Rechte, Kern-API und Frontend-Struktur liegen bei **Plan A**; Schnittstellen sind mit **⇄ A** markiert.

Verbindlicher Stack: Next.js (App Router, TS) · MariaDB · Docker Swarm (`docker stack deploy`) · ORM Drizzle/Prisma (A entscheidet, hier ORM-neutral) · Vitest/Playwright.

## 0. Kernentscheidungen auf einen Blick

| Thema | Empfehlung |
|---|---|
| Sessions | **Eigene DB-Sessions** (Lucia-Muster, opakes Token, nur Hash in DB) statt Auth.js v5 |
| Entra ID | OIDC Auth Code + PKCE, **Single-Tenant** als Standard, Tenant-Allowlist als Phase 2; Rollen über **App-Rollen** |
| Lokale Konten | Argon2id, Einladungs-Flow, Reset per Mail; **TOTP Pflicht für lokale Betreiber-Konten**, für Kunden optional (pro Kunde erzwingbar) |
| Kontoverknüpfung | Nie automatisch per E-Mail; nur explizit (eingeloggt verknüpfen oder vom Admin vorgemerkt) |
| VPN | MVP = **Dokumentation + automatische Transfernetz-Vergabe + Überschneidungserkennung**; Konfig-Generator Phase 2; Standort-Agenten Phase 3 |
| Reverse Proxy | **Caddy** (braucht keinen Docker-Socket, Auto-TLS) |
| Update-Logik | **Genau eine Implementierung** (`ipamctl` im Updater-Image); Web-UI und `setup.sh` sind nur zwei Auslöser |
| Vertrauensanker | Ed25519-signiertes Release-Manifest mit Image-**Digests**; Updater verifiziert selbst, Web-App ist nur Bote |
| DB-Migration | Eigener Job vor dem Rolling Update, Expand/Contract, kurzer Read-only-Wartungsmodus, Backup davor |

---

## 1. Authentifizierung

### 1.1 Session-Lösung – Bewertung

| Option | Pro | Contra |
|---|---|---|
| **Auth.js v5** (Entra + Credentials) | Entra-Provider fertig, verbreitet | Credentials-Provider faktisch nur mit JWT-Sessions (kein serverseitiger Widerruf); 2FA, Einladung, Reset, Lockout, Step-up, Rollen-Sync müssten ohnehin selbst gebaut werden; Account-Linking nur per „dangerous email linking"; v5 lange Beta, Projekt inzwischen im Wartungsmodus (Stand vor Umsetzung kurz gegenprüfen) |
| iron-session (verschlüsseltes Cookie) | Sehr simpel, kein DB-Zugriff | Stateless → kein Widerruf, keine Session-Liste, Rollenänderung greift erst nach Ablauf |
| **Eigene DB-Sessions (Lucia-Muster)** | Sofortiger Widerruf (Passwort-Reset, Kunde deaktiviert, Rollenänderung), Session-Liste im Profil, Step-up-Auth für Updater, ORM-neutral, ~500 Zeilen überschaubarer Code | Selbst zu testen und zu pflegen |
| Better Auth | Plugins für 2FA/API-Keys/Microsoft | Eigenes Schema/Adapter bindet an ORM-Entscheidung, Entra-Rollen-Mapping und Kundentrennung trotzdem Eigenbau |

**Empfehlung: eigene DB-Sessions.** Bausteine: `openid-client` (zertifizierter OIDC-Client: Discovery, PKCE, Nonce, ID-Token-Validierung), `@node-rs/argon2`, `otpauth` (TOTP), `zod`, `nodemailer`. Kein Auth-Framework.

Session-Details:
- Cookie `__Host-ipam_session`: HttpOnly, Secure, SameSite=Lax, Path=/; Wert = 32 Byte Zufall (base64url); DB speichert nur SHA-256.
- Laufzeiten (konfigurierbar): Idle 8 h, absolut 7 Tage (lokal) bzw. **12 h (Entra)** – so wirkt eine Deaktivierung im Tenant spätestens nach 12 h, die Neuanmeldung ist dank SSO unsichtbar.
- Rotation des Tokens bei Login, 2FA-Abschluss, Passwortwechsel. Passwort-Reset/Deaktivierung löscht alle Sessions des Users.
- **Step-up**: `sessions.reauth_at`; sensible Aktionen (Update starten, Rollen ändern, API-Token anlegen, VPN-Secret lesen, 2FA deaktivieren) verlangen Re-Auth ≤ 5 min. Lokal: Passwort + TOTP. Entra: Redirect mit `prompt=login&max_age=0`, Prüfung von `auth_time`.

### 1.2 Entra ID (OIDC)

- App-Registrierung: Web-Plattform, Redirect-URI `https://<domain>/api/auth/entra/callback`, Scopes `openid profile email`, vertraulicher Client (Client-Secret; Zertifikat später). Kein Graph-Zugriff nötig, solange App-Rollen genutzt werden.
- Flow: `GET /api/auth/entra/start?returnTo=` erzeugt `state`, `nonce`, PKCE-Verifier → kurzlebiges verschlüsseltes Cookie `__Host-ipam_oidc` (10 min) → Redirect. Callback prüft state/nonce/PKCE, Signatur, `iss`, `aud`, `tid`, `exp`.
- **Identitätsschlüssel ist `(tid, oid)`** – nie E-Mail/UPN (in Entra nicht verifiziert, „nOAuth"-Klasse).
- **Single- vs. Multi-Tenant**
  - *Standard: Single-Tenant* (Tenant des Betreibers), Issuer fest `https://login.microsoftonline.com/<tenantId>/v2.0`. Kunden mit M365 können bei Bedarf als B2B-Gäste in den Betreiber-Tenant eingeladen werden.
  - *Phase 2: Multi-Tenant mit Allowlist* – Tabelle `auth_tenants (tid, customer_id, default_role)`; Authority `organizations`, Issuer wird gegen das Template geprüft und `tid` muss in der Allowlist stehen. Ein Kunden-Tenant ist fest an genau einen Kunden gebunden, Betreiber-Rollen sind für Fremd-Tenants gesperrt.
- **Rollen-Mapping**: bevorzugt **App-Rollen** (`roles`-Claim, z. B. `IPAM.Superadmin`, `IPAM.NetAdmin`, `IPAM.Operator`, `IPAM.ReadOnly`). Gruppen (`groups`-Claim) optional – Nachteil: Overage ab ~200 Gruppen erfordert Graph-Abfrage. Mapping in `entra_role_mappings`; bei jedem Login werden Rollen mit `source='entra'` neu gesetzt (Entra ist für diese Nutzer maßgeblich, manuelle Zuweisung im IPAM gesperrt).
- **JIT-Provisioning**: Erster Login legt `users` + `user_identities` an, wenn mindestens eine gemappte Rolle vorliegt (oder `ENTRA_JIT_DEFAULT_ROLE` gesetzt ist). Sonst Seite „Kein Zugriff – bitte Administrator kontaktieren" + Audit-Eintrag. Name/E-Mail werden bei jedem Login aktualisiert.
- MFA für Entra-Nutzer erfolgt über Conditional Access; IPAM fordert kein zusätzliches TOTP.
- Logout: nur lokale Session (kein globaler M365-Logout); optionaler Button „auch bei Microsoft abmelden".
- Konfiguration in DB-Tabelle `auth_providers` (Secret verschlüsselt), per Admin-UI änderbar, Erstbefüllung durch `setup.sh`. Ablaufdatum des Client-Secrets wird gespeichert → Warnbanner 30 Tage vorher.

### 1.3 Lokale Konten

- **Hashing**: Argon2id (m = 64 MiB, t = 3, p = 1; Parameter im Hash, Rehash bei Login wenn veraltet). Dummy-Verify bei unbekanntem User (Timing).
- **Passwort-Policy**: 12–128 Zeichen, keine Kompositionsregeln, Sperrliste (gebündelte Top-100k-Liste, offline) + Prüfung gegen E-Mail/Name; optional HIBP-k-Anonymity (`AUTH_HIBP_CHECK`). Kein erzwungener periodischer Wechsel.
- **Einladungs-Flow (Kunden und lokale Mitarbeiter)**: Admin bzw. Kunden-Admin legt Nutzer an (E-Mail, Kunde, Rolle) → Mail mit Einmal-Link `/invite/<token>` (7 Tage) → Passwort setzen → ggf. TOTP einrichten → eingeloggt. Ohne SMTP: Link wird dem Einladenden einmalig angezeigt. Der erste Admin aus `setup.sh` nutzt denselben Flow.
- **Reset per Mail**: `/forgot-password` antwortet immer gleich (keine Enumeration); Token 32 Byte, nur Hash gespeichert, 30 min, einmalig; nach Erfolg alle Sessions und offenen Tokens ungültig, Benachrichtigungsmail. Reset ersetzt 2FA nicht.
- **TOTP-2FA** – Empfehlung:
  - **Pflicht** für lokale Konten mit Betreiber-Rollen (Superadmin/NetAdmin/Operator) – Einrichtung beim ersten Login erzwungen.
  - **Optional** für Kunden, erzwingbar pro Kunde (`customers.require_2fa` ⇄ A) oder global (`AUTH_2FA_POLICY=staff|all|optional`).
  - 10 Recovery-Codes (gehasht), TOTP-Secret AES-256-GCM-verschlüsselt, Replay-Schutz über `last_used_step`. Passkeys/WebAuthn als spätere Erweiterung.
- **Break-Glass**: Mindestens ein lokaler Superadmin bleibt immer bestehen (UI verhindert Löschen/Deaktivieren des letzten); `setup.sh reset-admin` als Notweg.

### 1.4 Kontoverknüpfung und Konflikte

- `users.email` ist eindeutig (normalisiert, lowercase). Ein User hat 0..n `user_identities` und optional ein lokales Passwort.
- Entra-Login mit unbekanntem `(tid, oid)`, aber E-Mail eines bestehenden Kontos: **kein Auto-Link**. Stattdessen:
  1. Admin hat das Konto für Entra **vorgemerkt** (`users.entra_link_pending`) und `tid` ist der Home-Tenant → Verknüpfung beim Login, Audit-Eintrag.
  2. Sonst Fehlerseite „Konto existiert bereits – lokal anmelden und unter *Profil → Sicherheit* Microsoft-Konto verknüpfen" (Verknüpfung nur aus eingeloggter Session mit Step-up).
- Kunden-Konten können nie Betreiber-Rollen über Entra erben (Mapping prüft `customer_id IS NULL`).
- Schalter `AUTH_STAFF_ENTRA_ONLY`: lokaler Passwort-Login für Betreiber-Konten deaktiviert (außer Break-Glass).
- E-Mail-Änderung nur mit Bestätigungslink an die neue Adresse.

### 1.5 CSRF, Server Actions, Middleware

- **Middleware ist keine Sicherheitsgrenze** (vgl. Middleware-Bypass CVE-2025-29927). Sie setzt nur Security-Header/CSP-Nonce und leitet bei fehlendem Cookie auf `/login`.
- **Autorisierung im Data-Access-Layer** (`server-only`): jede Server Action, jeder Route Handler und jede datenladende RSC geht durch Wrapper:
  - `authedAction(schema, permission, handler)` – Session → Wartungsmodus-Check → Permission → zod-Validierung → Handler → Audit.
  - `withApi(permission, handler)` für Route Handler (Cookie *oder* Bearer-Token).
  - ESLint-Regel + Test erzwingen, dass keine `"use server"`-Funktion/Route ohne Wrapper existiert (Ausnahmeliste: Login, Health, Callback).
- **CSRF**: SameSite=Lax + Origin-Prüfung. Server Actions: Next-interner Origin/Host-Vergleich, `serverActions.allowedOrigins` = `BASE_URL`. Route Handler (nicht-GET, Cookie-Auth): eigener `Origin`/`Sec-Fetch-Site`-Check in `withApi`. Bearer-Requests sind CSRF-frei. Login-CSRF über OIDC-`state` bzw. Origin-Check am Login-Formular.
- `returnTo` nur relative Pfade (kein Open Redirect). `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` fest aus Secret (stabil über Replikate/Builds).

### 1.6 API-Tokens

- Format `ipam_pat_<tokenId>_<secret>`; Secret 32 Byte, in DB nur SHA-256 (hohe Entropie → kein langsamer Hash nötig); Präfix sichtbar, Klartext einmalig angezeigt.
- An User gebunden → erbt Kundenbindung; wirksame Rechte = **Schnittmenge** aus Token-Scopes und aktuellen User-Rechten (zur Request-Zeit geprüft). Deaktivierter User ⇒ Token tot.
- Pflicht-Ablauf (max. 365 Tage), `last_used_at`/`last_used_ip`, Widerruf; Anlage erfordert Step-up. Tokens dürfen nie: Updater auslösen, Nutzer/Rollen verwalten, VPN-Secrets lesen.

### 1.7 Brute-Force-Schutz

Zähler in MariaDB (`rate_limit_buckets`, atomar per Upsert; kein Redis nötig):

| Schlüssel | Limit | Reaktion |
|---|---|---|
| Login pro Konto+IP | 5 Fehlversuche / 15 min | progressive Verzögerung |
| Login pro Konto | 10 / 15 min | temporäre Sperre 15 min + Mail an Inhaber (keine Dauersperre → kein DoS) |
| Login pro IP | 30 / 15 min | 429 |
| 2FA-Code pro Session | 5 Versuche | Login-Vorgang verworfen |
| Reset/Einladung anfordern | 3 / h pro Konto, 10 / h pro IP | still verwerfen |
| API-Token | 600 Req/min pro Token | 429 + `Retry-After` |

Client-IP nur aus `X-Forwarded-For` des eigenen Proxys (`TRUST_PROXY_HOPS`); Proxy-Port im `mode: host` veröffentlicht, sonst sieht die App nur die Ingress-IP. Einheitliche Fehlermeldung „Anmeldung fehlgeschlagen".

### 1.8 Login-Seite und Endpunkte

`/login`: Formular E-Mail + Passwort, darunter Trenner und Button **„Mit Microsoft anmelden"** (nur sichtbar, wenn Entra konfiguriert). Optional `ENTRA_DOMAIN_HINTS`: bei passender E-Mail-Domain direkt zu Entra mit `login_hint`.

| Pfad | Zweck |
|---|---|
| `/login`, `/login/2fa` | Passwort-Login, zweiter Faktor / Recovery-Code |
| `GET /api/auth/entra/start`, `GET /api/auth/entra/callback` | OIDC |
| `POST /api/auth/logout` | Session beenden |
| `/forgot-password`, `/reset-password/[token]`, `/invite/[token]` | Reset, Einladung |
| `/account/security` | Passwort, TOTP, Recovery-Codes, aktive Sessions, verknüpfte Identitäten, API-Tokens |
| `/admin/users`, `/admin/auth` | Nutzer/Einladungen (⇄ A für Rollen-UI), Entra-Konfig + Rollen-Mapping |

### 1.9 Tabellen (Schnittstelle ⇄ A)

| Tabelle | Wesentliche Spalten |
|---|---|
| `users` | `id`, `email` (uniq), `display_name`, `customer_id` NULL = Betreiber (FK ⇄ A), `password_hash` NULL, `password_changed_at`, `status` (invited/active/disabled), `must_change_password`, `entra_link_pending`, `locale`, `last_login_at`, Zeitstempel |
| `user_identities` | `id`, `user_id`, `provider` ('entra'), `tenant_id`, `subject` (oid), `email_at_link`, `linked_at`, `last_login_at`; uniq (`provider`,`tenant_id`,`subject`) |
| `sessions` | `id`, `user_id`, `token_hash` (uniq), `auth_method` (password/entra), `mfa_at`, `reauth_at`, `created_at`, `last_seen_at`, `idle_expires_at`, `absolute_expires_at`, `ip`, `user_agent` |
| `user_tokens` | `id`, `user_id`, `type` (invite/password_reset/email_change), `token_hash`, `payload` JSON, `expires_at`, `used_at`, `created_by` |
| `user_totp` | `user_id` PK, `secret_enc`, `key_version`, `confirmed_at`, `last_used_step` |
| `user_recovery_codes` | `id`, `user_id`, `code_hash`, `used_at` |
| `api_tokens` | `id`, `user_id`, `name`, `token_hash`, `scopes` JSON, `expires_at`, `last_used_at`, `last_used_ip`, `revoked_at` |
| `auth_providers` | `id`, `type`, `tenant_id`, `client_id`, `client_secret_enc`, `secret_expires_at`, `enabled`, `settings` JSON |
| `auth_tenants` (Phase 2) | `tid`, `customer_id`, `default_role_id`, `enabled` |
| `entra_role_mappings` | `id`, `claim_type` (app_role/group), `claim_value`, `role_id` (FK ⇄ A), `customer_id` NULL |
| `rate_limit_buckets` | `key_hash` PK, `window_start`, `count`, `blocked_until` |
| `system_state` | `key` PK, `value` JSON (Wartungsmodus, letzter Update-Check, Schema-Meta) |
| `audit_log` (gemeinsam, A führt) | `id`, `at`, `actor_user_id`, `actor_type` (user/token/system), `customer_id`, `action`, `target_type`, `target_id`, `ip`, `details` JSON |

**Erwartungen an A:** `roles`/`user_roles` (mit Spalte `source` manual/entra), Permission-Prüfung `can(ctx, permission, resource)`, `customers.require_2fa`. **B liefert an A:** `getAuthContext()` → `{ userId, customerId, roleIds, authMethod, mfa, reauthAt, tokenScopes? }`, `requirePermission()`, `authedAction`, `withApi`, `audit()`.

Annahme zum Rollenbild (A definiert final): Superadmin (System/Updates), NetAdmin (Netzeinstellungen + Gateways + VPN), Operator (Alltag, **keine** Gateway-/Netzänderung), ReadOnly, Kunden-Admin (eigene Nutzer + IPs), Kunden-Nutzer (eigene IPs).

---

## 2. VPN zwischen Standorten

### 2.1 Interpretation und Empfehlung

| Variante | Inhalt | Bewertung |
|---|---|---|
| (a) Dokumentieren | Tunnel, Transfernetze, Peers, Routen, Soll-Status | Geringes Risiko, hoher Nutzen, passt zum IPAM-Kern → **MVP** |
| (b) Konfiguration erzeugen | WireGuard-/strongSwan-Konfig als Download, Schlüsselerzeugung | Sinnvoller Aufsatz auf (a), herstellerabhängig → **Phase 2** |
| (c) IPAM erreicht Standorte | Agent pro Standort (Status, Discovery, ggf. Konfig-Pull) | Größter Aufwand und Angriffsfläche → **Phase 3, nur bei Bedarf** |

Empfehlung: Phase 1 = (a) plus automatische Transfernetz-Vergabe und Überschneidungserkennung. Kunden sehen das VPN-Modul nicht; Schreibrechte nur NetAdmin/Superadmin, Operator lesend.

- **Phase 2**: Generator-Templates (WireGuard `wg-quick`, strongSwan `swanctl.conf`, optional OPNsense/MikroTik-Snippets), Schlüsselerzeugung, Secret-Tresor, Mesh-/Hub-Spoke-Assistent.
- **Phase 3**: Agent-Container je Standort, **nur ausgehend** per HTTPS zum IPAM (Agent-Token, optional mTLS); meldet Tunnelstatus (`wg show`, `swanctl --list-sas`), optional Ping/ARP-Discovery. IPAM pusht nie ungefragt Konfiguration.

### 2.2 Datenmodell

| Tabelle | Wesentliche Spalten |
|---|---|
| `vpn_transfer_pools` | `id`, `name`, `cidr`, `family` (4/6), `alloc_prefix_len` (z. B. /31 oder /30; v6 /127 oder /64), `prefix_id` (⇄ A, Pool ist ein Prefix im Baum), `description` |
| `vpn_tunnels` | `id`, `name`, `type` (wireguard/ipsec_ikev2/openvpn/gre/other), `site_a_id`, `site_b_id` (⇄ A), `status` (planned/active/disabled/decommissioned), `transfer_pool_id`, `transfer_prefix_id` (⇄ A), `routing` (static/bgp/ospf), `transit` bool, `mtu`, `notes`, `created_by` |
| `vpn_endpoints` | `id`, `tunnel_id`, `side` (a/b), `site_id`, `device_name`, `gateway_id` NULL (⇄ A), `public_endpoint` (FQDN/IP), `port`, `tunnel_ip`, `public_key` (WG), `ike_id`, `asn`, `keepalive` |
| `vpn_routes` | `id`, `tunnel_id`, `direction` (a_to_b/b_to_a), `prefix_id` NULL (⇄ A) oder `cidr`, `kind` (site_prefix/custom), `metric`, `nat` bool |
| `vpn_secrets` (Phase 2) | `id`, `tunnel_id`/`endpoint_id`, `kind` (wg_private/wg_psk/ike_psk), `ciphertext`, `nonce`, `key_version`, `created_at`, `rotated_at` |
| `vpn_status` (Phase 3) | `tunnel_id`, `state`, `last_handshake_at`, `rx`, `tx`, `reported_by_agent`, `at` |

Topologien (Hub-and-Spoke, Mesh) sind Mengen von Punkt-zu-Punkt-Tunneln; ein Assistent erzeugt sie in Phase 2.

**⇄ A:** Transfernetze sind normale Prefixe im IP-Baum mit Rolle `transfer` und ohne Standort – so erscheinen sie im IP-Plan und nutzen dieselbe Überschneidungslogik. Benötigt von A: Prefix-Rolle `transfer`, Bereichsspalten (`ip_start`/`ip_end`), Hilfsfunktionen `cidrOverlaps`, `nextFreeSubnet(pool, len)` in einer gemeinsamen IP-Bibliothek; Hook beim Anlegen/Ändern eines Standort-Prefix (`vpn.checkPrefixConflicts(siteId, cidr)`).

### 2.3 Automatische Transfernetz-Vergabe

1. Tunnel anlegen → Pool wählen (Default je Adressfamilie).
2. In einer Transaktion: Pool-Zeile `SELECT … FOR UPDATE`, belegte Kind-Prefixe sortiert lesen, **erste Lücke** der Größe `alloc_prefix_len` nehmen, Prefix (Rolle `transfer`) anlegen, Tunnel verknüpfen, `tunnel_ip` beider Seiten setzen (erste/zweite Adresse).
3. Sicherheitsnetz: Unique-Constraint auf (Startadresse, Präfixlänge[, VRF]).
4. Pool erschöpft → klare Fehlermeldung + Auslastungsanzeige; manuelle Vorgabe eines Transfernetzes bleibt möglich (mit Überschneidungsprüfung). Löschen des Tunnels gibt das Netz frei (Status `decommissioned` hält es bis zur endgültigen Löschung).

### 2.4 Überschneidungserkennung

- **Direkt**: Beim Anlegen/Aktivieren eines Tunnels alle Prefixe von Standort A gegen Standort B (plus Custom-Routen) prüfen; Überlappung, wenn `a.start <= b.end AND b.start <= a.end`.
- **Transitiv**: Standorte = Knoten, aktive Tunnel mit `transit = true` = Kanten → Zusammenhangskomponenten; innerhalb einer Komponente müssen alle gerouteten Prefixe disjunkt sein.
- **Verhalten**: Konflikt blockiert standardmäßig; NetAdmin kann mit Begründung überschreiben (Route erhält `nat = true`, Audit-Eintrag). Seite „VPN → Konflikte" listet alle offenen Überschneidungen; derselbe Check läuft, wenn in einem verbundenen Standort ein neues Prefix angelegt wird.
- Führt A VRFs/Routing-Domänen ein, gilt die Prüfung je VRF.

### 2.5 Schlüssel und Secrets

- **MVP**: keine privaten Schlüssel im IPAM – nur Public Keys, IDs und ein Freitext „PSK liegt in …".
- **Phase 2**: optional serverseitige Erzeugung (X25519/PSK). Zwei Modi: *einmalig ausgeben, nicht speichern* (Default) oder *verschlüsselt speichern* (AES-256-GCM-Envelope, Schlüssel aus Docker-Secret `ipam_app_encryption_key`, `key_version` für Rotation, AAD = Datensatz-ID).
- Zugriff auf Secrets: NetAdmin/Superadmin, Step-up, jeder Lesezugriff im Audit-Log; nie in Listen-/API-Antworten, nie per API-Token.
- DB-Dumps enthalten nur Ciphertext – der Schlüssel muss getrennt gesichert werden (`setup.sh export-keys`, siehe 3.6).

---

## 3. Deployment und Updater

### 3.1 Bausteine

| Artefakt | Inhalt |
|---|---|
| Image `zorma-ipam-app` | Next.js `output: standalone`, non-root, enthält `scripts/migrate.mjs`, `scripts/create-admin.mjs`, `scripts/healthcheck.mjs` |
| Image `zorma-ipam-updater` | `ipamctl` (TypeScript/Node, kein Framework) + Docker-CLI + `mariadb-client` + `zstd` + `age`; enthält `/bundle/stack.yml` und Konfig-Templates der jeweiligen Version |
| `setup.sh` | Bootstrap + dünner Auslöser für `ipamctl` |
| Release-Manifest | `release.json` + `release.json.sig` (Ed25519), Kanal-Index `channels/<kanal>.json` |

Host-Layout (`IPAM_HOME`, Default `/opt/zorma-ipam`): `config/ipam.env` (0600), `state/` (Job-Journale, `current.json`, `previous.json`, je Release eine Kopie von Stack-Datei + Manifest), `backups/`, `setup.sh`.

### 3.2 Stack-Datei (`deploy/stack.yml`, Stack-Name `ipam`)

| Service | Netze | Besonderheiten |
|---|---|---|
| `proxy` (Caddy) | `edge_net` | Ports 80/443 `mode: host` (echte Client-IP); Caddyfile als Docker-Config; Volume `caddy_data`; blockt `/api/health/*` von außen; `TLS_MODE` acme/custom/internal/off |
| `app` | `edge_net`, `db_net`, `updater_net` | kein veröffentlichter Port; `read_only`, `cap_drop: ALL`, tmpfs `/tmp`; **kein Docker-Socket**; Healthcheck `node scripts/healthcheck.mjs` → `/api/health/live` |
| `mariadb` (LTS) | `db_net` | Volume `db_data`; Placement `node.labels.ipam.db == true`; `update_config.order: stop-first`; Healthcheck `healthcheck.sh --connect --innodb_initialized`; Docker-Config `mariadb.cnf` (utf8mb4) |
| `updater` | `updater_net` | Placement `node.role == manager`; Bind `/var/run/docker.sock`, `state/`; kein Port, kein Internetzugang |
| `backup` | `db_net` | Updater-Image im Modus `ipamctl backup-scheduler`; **ohne Socket**; Bind `backups/`; Zeitplan + Aufbewahrung |
| Migration | – | kein Dauer-Service: `ipamctl` startet sie als einmaligen Swarm-Job (`--mode replicated-job`) |

- **Netze**: `edge_net`; `db_net` (`internal: true`); `updater_net` (`internal: true`, verschlüsselt). Der Updater ist nur für `app` erreichbar.
- **Rolling Update `app`**: `update_config: { order: start-first, parallelism: 1, monitor: 30s, failure_action: rollback }`, `rollback_config: { order: start-first }`, `restart_policy: on-failure`. Standard 1 Replikat (2 möglich, da Sessions in der DB liegen).
- **Secrets** (extern, von `setup.sh` erzeugt, versionierte Namen `…_v1` für Rotation): `ipam_db_root_password`, `ipam_db_app_password`, `ipam_db_migrate_password`, `ipam_app_secret_key` (HKDF → Cookie-/Action-Schlüssel), `ipam_app_encryption_key` (Keyring für TOTP/Entra-/VPN-Secrets), `ipam_updater_token`, `ipam_smtp_password`, optional `ipam_tls_cert`/`ipam_tls_key`.
- **Zwei DB-Benutzer**: `ipam_app` (nur DML; auf `audit_log` nur INSERT/SELECT) und `ipam_migrate` (DDL, nur vom Migrations-Job genutzt).
- **Logging**: `json-file` mit `max-size: 10m`, `max-file: 5` je Service.
- **Single-Node-Swarm ist Standard.** Mehrknoten: DB per Node-Label gepinnt, `IPAM_HOME`-Binds nur auf dem Manager, `--with-registry-auth` für private Registries.
- Entwicklung: `deploy/compose.dev.yml` (MariaDB, Mailpit, Mock-OIDC) – hier darf `MIGRATE_ON_START=true` gelten, in Produktion nie.

### 3.3 Release-Manifest und Vertrauenskette

`release.json` (signiert): `schema`, `version`, `channel`, `publishedAt`, `images` (alle Services **mit `@sha256:`-Digest**), `minUpgradeFrom`, `minDockerVersion`, `db: { schemaVersion, reversible, contract }`, `securityFix`, `changelog` (Markdown).

- Signatur: Ed25519 (detached), Public Keys (primär + Offline-Reserve) eingebettet in Updater-Image **und** `setup.sh`; Schlüsselwechsel über vom alten Schlüssel signiertes `nextKeys`.
- Da das Manifest Digests pinnt und die Stack-Datei im (gepinnten) Updater-Image liegt, deckt eine Signatur alles ab.
- **Der Updater verifiziert selbst**: Signatur, Kanal, `version > current`, `minUpgradeFrom <= current`, Registry-Allowlist. Die Web-App lädt Manifest und Signatur nur herunter und reicht sie durch – der Transportweg muss nicht vertrauenswürdig sein, der Updater braucht keinen Internetzugang.
- Kanäle `stable` (Default) und `beta`; Kanalwechsel nur per `setup.sh config`.
- Update-Check: täglich und beim Öffnen der Seite; überträgt keine Installationsdaten; abschaltbar (`UPDATE_CHECK_ENABLED`). Air-Gap (Manifest-Upload + `docker load`) als spätere Erweiterung.

### 3.4 Update-Ablauf (`ipamctl update`, identisch für Web und Shell)

Der Ablauf läuft als **eigenständiger Swarm-Job außerhalb des Stacks** (`ipam-job-<id>`, Image = Updater der **Zielversion** per Digest, mit Socket, `state/`, `backups/`, DB-Secrets). Dadurch darf `stack deploy` den `updater`-Service selbst ersetzen, und jedes Release bringt seine eigene Update-Logik mit. Jeder Schritt ist idempotent und wird nach `state/jobs/<id>.jsonl` journalisiert.

| # | Schritt | Bei Fehler |
|---|---|---|
| 0 | Preflight: Signatur, Versionspfad, Docker-Version, Manager-Node, freier Plattenplatz, DB gesund, Job-Lock | Abbruch, nichts verändert |
| 1 | Images per Digest ziehen | Abbruch |
| 2 | Wartungsmodus an (`system_state.maintenance`, App wird read-only + Banner) | Abbruch |
| 3 | Backup `mariadb-dump --single-transaction` → `backups/pre-update-<von>-<nach>-<ts>.sql.zst` + Prüfsumme + Metadaten; Verifikation | Wartung aus, Abbruch |
| 4 | Migration als Job mit neuem App-Image (`ipam_migrate`, Advisory-Lock `GET_LOCK`) | **Restore aus Schritt 3** (MariaDB-DDL ist nicht transaktional), Wartung aus |
| 5 | `docker stack deploy -c /bundle/stack.yml` mit Digests; warten auf `UpdateStatus = completed` aller Services | Swarm-Auto-Rollback + Redeploy des vorherigen Bundles |
| 6 | Verifikation: `/api/health/ready` meldet Zielversion + kompatibles Schema, mehrfach in Folge | wie 5 |
| 7 | Abschluss: `previous.json`/`current.json` schreiben, Wartung aus, alte Images aufräumen (Vorgänger bleibt), Ergebnis ins Journal | – |

- Der Read-only-Wartungsmodus (typisch 1–2 min) garantiert, dass ein Restore keine Kundeneingaben verliert. Leserechte bleiben erhalten.
- Die App schreibt nach dem Neustart Start/Ende/Ergebnis des Jobs ins `audit_log`.
- Versions-Skew: Clients erkennen eine neue Build-ID und zeigen „Neu laden"; Sessions überleben das Update (DB).

### 3.5 Migrationen, Rollback, Downgrade

- **Vertrag ⇄ A (ORM-neutral)**: `scripts/migrate.mjs` – idempotent, Exit-Code 0/≠0, nimmt Advisory-Lock, gibt Schema-Version aus (intern `drizzle migrate` bzw. `prisma migrate deploy`). Die App migriert in Produktion **nie beim Start**, sondern prüft nur: `appVersion >= schema_meta.min_app_version`, sonst `ready = false`.
- **Expand/Contract**: Release N erweitert nur (neue Tabellen/Spalten nullable, Dual-Write) → alte App läuft mit neuem Schema weiter. Release N+1 räumt auf (`contract: true`, erhöht `min_app_version`, `minUpgradeFrom = N`). CI-Lint verbietet `DROP`/`RENAME`/`NOT NULL ohne Default` in Nicht-Contract-Migrationen.
- **Rollback** (automatisch bei Fehler, manuell über „Auf Vorversion zurück"): `reversible`-Release → nur Images zurück, Schema bleibt. `contract`-Release → Rollback nur per Restore des Pre-Update-Backups; die UI kennzeichnet solche Updates vorab deutlich.
- **Versionssprünge**: Ist `current < minUpgradeFrom`, zeigt die UI den Pfad (z. B. 1.2 → 1.3 → 1.5); der Updater erzwingt ihn.
- **Downgrade** auf beliebige ältere Version wird nicht unterstützt – nur Vorversion (siehe oben) oder `setup.sh restore`.

### 3.6 `setup.sh`

Befehle: `install` · `update [--version X | --channel K]` · `status` · `backup` · `restore <datei>` · `rollback` · `config` · `reset-admin` · `export-keys` · `uninstall`.
Flags: `--non-interactive`, `--config <datei>`, `--yes`, `--dry-run`, `--ipam-home <pfad>`.

**Installation**
1. Voraussetzungen: root, OS (Debian/Ubuntu/RHEL-Familie), Architektur amd64/arm64, RAM/Platte, Ports 80/443 frei, DNS der Domain.
2. Docker Engine ≥ 24 prüfen; Installation aus dem offiziellen Repo nur nach Rückfrage.
3. Swarm: `docker swarm init` falls inaktiv; Worker-Node → Abbruch; Node-Label `ipam.db=true` setzen.
4. Abfragen: Domain/`BASE_URL`, TLS-Modus (+ ACME-Mail), Kanal, SMTP, **Entra** (Tenant-ID, Client-ID, Secret; zeigt die zu registrierende Redirect-URI an; überspringbar), erster Admin (E-Mail, Name), Backup-Zeitplan.
5. Secrets erzeugen (`openssl rand`) und nur anlegen, wenn nicht vorhanden; `config/ipam.env` schreiben.
6. Manifest des Kanals laden und Signatur prüfen (OpenSSL ≥ 3, Fallback: gepinnter Bootstrap-Container).
7. `ipamctl install` als Job: Images ziehen → DB starten → Migration → Stack deployen → Healthcheck.
8. Ersten Admin anlegen (`create-admin.mjs`) → **Einmal-Link** im Terminal (gleicher Einladungs-Flow, kein Passwort in der Shell); nicht-interaktiv alternativ `IPAM_ADMIN_PASSWORD_FILE`.
9. Abschlussausgabe: URL, Pfade, Hinweis auf `export-keys` (ohne `ipam_app_encryption_key` sind TOTP-/VPN-/Entra-Secrets nach Totalverlust nicht wiederherstellbar; Export passphrase-verschlüsselt).

**Update**: Kanal-Index laden → Version wählen (Liste oder `--version`) → Changelog bestätigen → derselbe `ipamctl update`-Job wie im Web, Journal wird live im Terminal ausgegeben. Funktioniert auch, wenn App oder Updater-Service defekt sind (**Rettungsweg**).

**Eigenschaften**: idempotent (jeder Schritt prüft Ist-Zustand; `install` auf bestehender Installation wechselt in `config`/`update`); nicht-interaktiv über `--config` bzw. `IPAM_*`-Variablen, Secrets über `*_FILE`; definierte Exit-Codes; `shellcheck`-sauber, POSIX-nahes Bash, Tests mit `bats`.

### 3.7 Web-Updater

**Sicherheitsarchitektur**
- Die Web-App hat **keinen Docker-Socket**. Sie spricht ausschließlich die kleine HTTP-API des `updater`-Service im internen Netz an.
- Authentifizierung App → Updater: gemeinsames Secret `ipam_updater_token`, HMAC über Zeitstempel + Nonce + Methode + Pfad + Body-Hash (±60 s, Nonce-Cache gegen Replay).
- **Whitelist** – es gibt nur diese Aktionen, keine freien Parameter für Images, Befehle, Mounts oder Service-Namen:

| Updater-Endpunkt | Wirkung |
|---|---|
| `GET /v1/status` | Aktuelle Version, laufender Job, letztes Ergebnis |
| `POST /v1/updates` `{manifest, signature, requestedBy}` | Verifiziert, startet Update-Job |
| `GET /v1/jobs/:id`, `GET /v1/jobs/:id/events?since=` | Schritte und Logzeilen |
| `POST /v1/backups`, `GET /v1/backups` | Backup-Job starten, Liste (Metadaten) |
| `POST /v1/rollback` | Zurück auf `previous.json` (nur wenn zulässig) |

- Ein Job zur Zeit; Rate-Limit für Backups. **Restore, Konfigurations- und Kanaländerungen gibt es nur über `setup.sh`.**
- Worst Case bei vollständig kompromittierter Web-App: Auslösen eines Updates auf ein gültig signiertes neueres Release, eines Backups oder des Rollbacks auf die Vorversion – keine beliebigen Images, kein Host-Zugriff.

**App-Seite** (`/admin/system/updates`, Permission `system.update`, nur Superadmin)
- Anzeige: installierte Version, Kanal, letzter Check, verfügbare Versionen mit Changelog (Markdown, sanitisiert), Kennzeichen *Sicherheitsupdate*, *nicht ohne Restore rückrollbar*, *Zwischenversion nötig*; Job-Historie; Backup-Liste.
- Auslösen: Button → **Re-Auth** (Step-up ≤ 5 min) → Bestätigung durch Eintippen der Zielversion → Job.
- Fortschritt live: `GET /api/admin/system/updates/jobs/:id/stream` (SSE, reicht Updater-Events durch); Client verbindet sich mit `Last-Event-ID` neu, weil die App während des Rolling Updates wechselt; danach „Neu laden".
- Weitere App-Endpunkte: `GET /api/admin/system/version`, `GET|POST /api/admin/system/updates`, `GET|POST /api/admin/system/backups`, `POST /api/admin/system/rollback`, `GET /api/health/live`, `GET /api/health/ready`.
- Banner für Superadmins bei verfügbarem Update; keine automatischen Updates im Standard.

### 3.8 Backup und Restore

- **Geplant** (`backup`-Service): `mariadb-dump --single-transaction --routines --triggers` → zstd → `backups/`; Prüfsumme + Metadaten (App-/Schema-Version); Aufbewahrung `BACKUP_RETENTION_DAILY`/`_WEEKLY`; optional `age`-Verschlüsselung (`BACKUP_AGE_RECIPIENTS`).
- **Vor jedem Update** automatisch; **manuell** über UI oder `setup.sh backup`.
- **Restore** (`setup.sh restore <datei>`): Prüfsumme → App auf 0 skalieren → Sicherheits-Dump des Ist-Zustands → DB neu anlegen + Import → zur Backup-Version passendes Release deployen → Healthcheck.
- Phase 2: Offsite-Ziel (S3/SFTP), Binlog für Point-in-Time, Download über UI (Superadmin + Step-up).
- Monitoring: Alter des letzten erfolgreichen Backups auf der Systemseite, Warnung bei Überschreitung.

### 3.9 Logging und Audit

- Strukturierte JSON-Logs nach stdout (Request-ID, keine Secrets/Tokens/Passwörter), Docker-Logrotation.
- `audit_log` append-only (DB-Grant). Ereignisse aus diesem Bereich: `auth.login.success|failure`, `auth.logout`, `auth.password.changed|reset`, `auth.2fa.enabled|disabled`, `auth.identity.linked`, `auth.token.created|revoked`, `auth.session.revoked`, `user.invited`, `auth.mapping.changed`, `system.update.started|succeeded|failed|rolled_back`, `system.backup.created`, `vpn.tunnel.*`, `vpn.secret.read`, `vpn.overlap.overridden`.
- Aufbewahrung `AUDIT_RETENTION_DAYS` (Default 365); Kunden-Admins sehen nur Ereignisse ihres Kunden (⇄ A).
- Periodische Aufgaben (Session-Cleanup, Update-Check, Audit-Bereinigung) über einen kleinen In-App-Scheduler (`instrumentation.ts`) mit DB-Advisory-Lock.

### 3.10 Konfigurationsvariablen

| Variable | Zweck | Default |
|---|---|---|
| `BASE_URL` | Öffentliche URL (Cookies, Redirects, Origin-Check) | – (Pflicht) |
| `TLS_MODE`, `ACME_EMAIL` | acme / custom / internal / off | `acme` |
| `TRUST_PROXY_HOPS` | Anzahl vertrauenswürdiger Proxys | `1` |
| `DB_HOST`, `DB_NAME`, `DB_USER`, `DB_PASSWORD_FILE` | Datenbank | `mariadb`, `ipam`, `ipam_app` |
| `APP_SECRET_KEY_FILE`, `APP_ENCRYPTION_KEY_FILE` | Schlüsselmaterial | Secrets |
| `SESSION_IDLE_HOURS`, `SESSION_ABSOLUTE_HOURS`, `SESSION_ENTRA_ABSOLUTE_HOURS` | Laufzeiten | `8`, `168`, `12` |
| `AUTH_LOCAL_ENABLED`, `AUTH_STAFF_ENTRA_ONLY` | Login-Wege | `true`, `false` |
| `AUTH_2FA_POLICY` | `staff` / `all` / `optional` | `staff` |
| `AUTH_PASSWORD_MIN_LENGTH`, `AUTH_HIBP_CHECK` | Passwort-Policy | `12`, `false` |
| `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET_FILE` | Erstbefüllung von `auth_providers` | leer |
| `ENTRA_JIT_DEFAULT_ROLE`, `ENTRA_DOMAIN_HINTS` | JIT / Home-Realm | leer |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD_FILE`, `SMTP_FROM`, `SMTP_TLS` | Mailversand | leer |
| `UPDATE_CHANNEL`, `UPDATE_CHECK_ENABLED`, `UPDATE_MANIFEST_BASE_URL` | Updater | `stable`, `true`, Projekt-URL |
| `UPDATER_URL`, `UPDATER_TOKEN_FILE` | App → Updater | `http://updater:9000` |
| `BACKUP_CRON`, `BACKUP_RETENTION_DAILY`, `BACKUP_RETENTION_WEEKLY`, `BACKUP_AGE_RECIPIENTS` | Backups | `0 2 * * *`, `14`, `8`, leer |
| `AUDIT_RETENTION_DAYS`, `LOG_LEVEL` | Betrieb | `365`, `info` |
| `IPAM_HOME`, `APP_REPLICAS` | Host-Pfad, Skalierung | `/opt/zorma-ipam`, `1` |

---

## 4. Security und CI

### 4.1 OWASP-Schwerpunkte

| Risiko | Maßnahme |
|---|---|
| Broken Access Control / IDOR | Zentrale Wrapper + DAL mit Kunden-Scope (⇄ A); fremde Objekte liefern 404; Gateway-/Netzfelder serverseitig gesperrt, nicht nur im UI ausgeblendet |
| Authentifizierungsfehler | Abschnitte 1.3–1.7; Session-Rotation; einheitliche Fehlermeldungen |
| Kryptografie | Argon2id, AES-256-GCM mit Keyring, TLS erzwungen (HSTS), Secrets nur als Docker-Secrets |
| Injection | ORM-Parameterbindung, zod `.strict()`; `ipamctl` ruft Prozesse nur mit Argument-Arrays auf, nie Shell-Interpolation |
| Fehlkonfiguration | CSP mit Nonce, `frame-ancestors 'none'`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`; non-root, read-only Container; interne Netze |
| Lieferkette / Integrität | Signiertes Manifest, Digest-Pinning, SBOM, Lockfile, Abhängigkeits- und Image-Scans |
| SSRF / Open Redirect | Feste Hosts (Entra, Manifest-URL), keine nutzerdefinierten URLs; `returnTo` nur relativ |
| Logging/Alarmierung | Audit-Log, Mail bei Kontosperre, Warnungen für Backup-Alter und Secret-Ablauf |
| Fehlerbehandlung | Keine Stacktraces an Clients; Fail-closed bei Auth-/Permission-Fehlern |

Rate-Limits: siehe 1.7; zusätzlich Update-Check (1/min) und Updater-Jobs (einer zur Zeit).

### 4.2 Tests zur Mandantentrennung

- **Integrationsmatrix (Vitest + echte MariaDB)**: Fixture mit zwei Kunden und allen Rollen; für jede registrierte Route/Server Action × Rolle wird der erwartete Status geprüft. Ein Test schlägt fehl, wenn eine neue Route nicht in der Matrix steht.
- **Canary-Test**: Token/Session von Kunde A gegen alle Objekt-IDs von Kunde B → durchgehend 404, keine Datenlecks in Listen, Suche, Export, Audit.
- **Gateway-Schutz**: Kunden- und Operator-Rollen senden direkte Schreibrequests auf Netz-/Gateway-Felder → abgelehnt.
- **Playwright-E2E**: Passwort-Login, 2FA, Einladung und Reset (Mailpit), Entra-Login gegen Mock-OIDC, Kontokonflikt, Session-Widerruf, Step-up vor Update.
- **Updater**: Manifest mit falscher Signatur, älterer Version, fremder Registry, Replay → jeweils abgelehnt.

### 4.3 CI-Pipeline (Annahme: GitHub Actions + GHCR)

- **Pull Request**: ESLint + `tsc` · Vitest Unit · Integration mit MariaDB-Service · Migrations-Check (leer → aktuell, Vorrelease → aktuell, Expand-Lint) · Build · Playwright gegen `compose.dev.yml` · `shellcheck` + `bats` für `setup.sh` · `hadolint` · Abhängigkeits-Audit · Secret-Scan · SAST.
- **Release (Tag `v*`)**: Multi-Arch-Build (amd64/arm64) → Push → Image-Scan + SBOM + Provenance → `release.json` mit Digests erzeugen → Ed25519-Signatur (geschütztes Environment) → GitHub-Release-Assets → Kanal-Index aktualisieren.
- **Kanäle**: `vX.Y.Z-beta.N` → `beta`; Promotion nach `stable` als eigener Workflow mit manueller Freigabe.
- **Upgrade-Test (nightly + vor Promotion)**: letzte Stable per `setup.sh --non-interactive` in frischer VM installieren → Update auf Kandidat → Healthcheck → Rollback-Test → Restore-Test.

---

## 5. Arbeitspakete

| ID | Paket | Inhalt | Abhängig von | Größe |
|---|---|---|---|---|
| **B1** | Auth-Kern | Sessions, Passwort-Login, `getAuthContext`, `authedAction`/`withApi`, CSRF, Rate-Limit, Middleware/Header, Login-Seite, ESLint-Regel | A: Projektgerüst + `users`/Rollen-Schema | L |
| **B2** | Entra/SSO | OIDC-Flow, JIT, Rollen-Mapping, Kontoverknüpfung, `/admin/auth`, Mock-OIDC-Tests | B1-Schnittstelle (`createSession`) | M |
| **B3** | Konto-Lifecycle | Mail-Modul + Templates, Einladung, Reset, TOTP + Recovery, `/account/security`, API-Tokens, Step-up-Dialog | B1 | L (teilbar: Mail/Einladung/Reset ↔ 2FA/Tokens) |
| **B4** | VPN-Modul | Tabellen, Transfernetz-Vergabe, Überschneidungsprüfung, Tunnel-UI + Konfliktseite | A: Standorte/Prefixe/IP-Bibliothek, B1-Wrapper | M |
| **B5** | Stack und Images | Dockerfiles, `stack.yml`, Caddy, MariaDB-Config, Health-Endpunkte, `migrate.mjs`-Vertrag, `compose.dev.yml`, `backup`-Service | A: ORM-Wahl (nur für `migrate.mjs`) | M |
| **B6** | `ipamctl` + Updater-Service | Manifest-Verifikation, Job-Journal, Backup/Restore, Migration, Deploy, Rollback, HTTP-API mit HMAC | B5 (Stack-Datei), Vertrag aus B8 | L |
| **B7** | `setup.sh` | Install/Update/Config/Restore/Reset-Admin, nicht-interaktiv, `bats`-Tests, Installationsdoku | B6 (CLI-Vertrag), B5 | M |
| **B8** | Web-Updater-UI | Updater-Client, Systemseiten, Re-Auth-Flow, SSE-Fortschritt, Backup-Ansicht, Update-Banner | B1/B3 (Step-up), Updater-API-Vertrag | M |
| **B9** | CI, Release, Security-Tests | Workflows, Manifest-Erzeugung + Signatur, Upgrade-Test, Mandantentrennungs-Matrix, E2E-Auth | läuft parallel, zieht zuletzt alles zusammen | M |

**Vorab festzulegende Verträge (Tag 1, damit alles parallel startet):** (1) Auth-Kontext + Wrapper-Signaturen (B1 ⇄ A), (2) Tabellennamen/FKs aus 1.9 und 2.2 (⇄ A), (3) Updater-API + Manifest-Schema als gemeinsames zod-Paket (B6 ⇄ B8 ⇄ B9), (4) `ipamctl`-CLI + Journal-Format (B6 ⇄ B7), (5) `migrate.mjs`/Health-Vertrag (B5 ⇄ A).

**Vorschlag bei 12 Agenten gesamt:** 6 für diesen Bereich – B1 · B2 · B3 · B4 · B5+B7 · B6; anschließend B8 (vom B1-Agenten) und B9 (vom B5-Agenten). Kritischer Pfad: B1 → B3 → B8 sowie B5 → B6 → B7.

Vorgeschlagene Dateibereiche (konfliktarm): `src/lib/auth/**`, `src/app/(auth)/**`, `src/app/api/auth/**`, `src/app/account/**` (B1–B3) · `src/lib/vpn/**`, `src/app/**/vpn/**` (B4) · `deploy/**`, `scripts/**` (B5) · `updater/**`, `packages/updater-contract/**` (B6) · `setup.sh`, `tests/setup/**` (B7) · `src/app/**/admin/system/**`, `src/lib/updater-client/**` (B8) · `.github/workflows/**`, `tests/security/**`, `tests/e2e/auth/**` (B9).

---

## 6. Offene Fragen und Annahmen

### Offene Fragen an den Nutzer

1. **VPN-Umfang**: Reicht zunächst Dokumentation + Transfernetz-Vergabe + Überschneidungsprüfung (a)? Wird Konfig-Erzeugung (b) gewünscht – und für welche Technik/Geräte (WireGuard, IPsec; OPNsense, MikroTik, Fortinet …)?
2. **Entra**: Nur der eigene Tenant, oder sollen Kunden mit M365 sich mit ihrem Tenant anmelden können? Ist Rollenvergabe über App-Rollen in Entra in Ordnung (statt Gruppen)?
3. **2FA**: Pflicht für lokale Betreiber-Konten und optional für Kunden – passt das, oder Pflicht für alle?
4. **SMTP**: Steht ein Mailserver für Einladungen/Passwort-Reset bereit?
5. **Erreichbarkeit/TLS**: Ist das System aus dem Internet erreichbar (Let's Encrypt) oder intern (eigenes Zertifikat / vorgelagerter Proxy)?
6. **Release-Quelle**: Öffentliche Registry (GHCR) oder private Registry? Werden Installationen ohne Internetzugang benötigt?
7. **Wartungsfenster**: Ist ein kurzer Read-only-Modus (1–2 min) während eines Updates akzeptabel?
8. **Automatische Updates** (z. B. Sicherheitspatches nachts) gewünscht, oder nur Hinweis + manuelles Auslösen?
9. **Backups**: Externes Ziel (S3/SFTP) und Verschlüsselung nötig? Gewünschte Aufbewahrung?
10. **Betrieb**: Bleibt es bei einem Server (Single-Node-Swarm)? Welche Linux-Distributionen muss `setup.sh` unterstützen?
11. **API-Tokens für Kunden** erlaubt? **IPv6** für Transfernetze nötig? UI-/Mail-Sprachen (DE/EN)?

### Annahmen (gelten bis zur Klärung)

- Single-Node-Swarm, Server aus dem Internet erreichbar, TLS per ACME, Images öffentlich auf GHCR, CI auf GitHub Actions.
- Entra Single-Tenant mit App-Rollen; Kunden nutzen überwiegend lokale Konten.
- VPN-MVP ist rein dokumentierend; private Schlüssel werden zunächst nicht gespeichert.
- SMTP vorhanden; ohne SMTP werden Einladungs-/Reset-Links dem Admin angezeigt.
- Kurzer Read-only-Wartungsmodus beim Update ist akzeptabel; keine automatischen Updates.
- MariaDB LTS, eine Instanz, keine Replikation; Hochverfügbarkeit ist nicht Teil des MVP.
- Rollenbild wie in 1.9 skizziert; Plan A definiert Rollen und Permissions verbindlich.
- Restore, Kanalwechsel und Infrastruktur-Konfiguration erfolgen bewusst nur über `setup.sh`, nicht im Web.
