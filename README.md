<img src="public/icon.svg" width="64" height="64" alt="">

# Zorma IPAM

IP-Adressverwaltung (IPAM) für Betreiber mit Kundenportal – Open Source unter
[AGPL-3.0-or-later](LICENSE).

Zorma IPAM dokumentiert Standorte, VLANs, IPv4- und IPv6-Netze samt Gateways, DHCP-Bereichen und
Adressen, weist Netze und Einzel-IPs Kunden zu und gibt diesen Kunden ein eigenes Portal, in dem
sie ihre Adressen selbst pflegen. Es läuft als Docker-Stack mit signierten Releases, Web-Updater
und automatischem Rollback.

![Prefix-Baum mit Containern und Netzen](docs/screenshots/prefix-baum.png)

## Funktionsumfang

| Bereich               | Umfang                                                                                                                                                                                                                                  |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Prefix-Hierarchie** | Container und Netze für IPv4 und IPv6 in einem Baum. Überlappungsprüfung, freie Blöcke, „nächstes freies Netz“, Aufteilen, Papierkorb mit Wiederherstellen. Jede IP und jedes Netz existiert systemweit genau einmal (keine VRFs).      |
| **Netze**             | VLAN, DNS, DHCP-Bereiche und 0..n Gateways mit Rolle (primary, secondary, VRRP-/HSRP-VIP, FHRP-Mitglied, Anycast), Gruppe und Priorität. Änderungen nur über den Vorgang „Netz bearbeiten“ mit Differenzansicht und Pflichtbegründung.  |
| **IP-Adressen**       | Status reserviert, vergeben, Gateway, DHCP – „frei“ wird immer berechnet. Listen- und Rasteransicht, nächste freie IP, Mehrfachbearbeitung, Verlauf je Adresse.                                                                         |
| **Kunden**            | Netze und Einzel-IPs zuweisen, mit Zuweisungshistorie („wem gehörte Adresse X am Datum Y?“).                                                                                                                                            |
| **Kundenportal**      | Kunden sehen nur ihre Netze und Einzel-IPs, pflegen ihre Adressen und verwalten eigene Benutzer. Netzeinstellungen und Gateways sehen sie nur lesend; vom Betrieb gesperrte und DHCP-verwaltete Adressen sind für sie nicht änderbar.   |
| **Rechte**            | Sechs feste Rollen (Superadmin, Netzadmin, Operator, Nur lesen, Kunde-Admin, Kunde-Benutzer) mit Scope global, Standort oder Kunde. Gateways sind vierfach geschützt: eigener Vorgang, Eingabeschema, Service-Regel, Datenbank-Trigger. |
| **Anmeldung**         | Lokale Konten sind immer verfügbar (Einladung, Passwort-Reset, optional TOTP-2FA). Optional Microsoft Entra ID für den eigenen Tenant mit Rollen-Mapping. Persönliche API-Tokens. Erneute Anmeldung vor kritischen Aktionen.            |
| **VPN**               | Dokumentation von Site-to-Site-Tunneln: Transfernetze automatisch aus einem Pool, Erkennung von Überschneidungen zwischen verbundenen Standorten. Es werden keine Konfigurationen erzeugt und keine privaten Schlüssel gespeichert.     |
| **Werkzeuge**         | Globale Suche (IP, CIDR, Hostname, MAC, Kunde), Dashboard mit Auslastung, CSV-Export und -Import mit Probelauf, Audit-Log mit Differenzen.                                                                                              |
| **API**               | REST unter `/api/v1` mit denselben Rechten wie die Oberfläche; OpenAPI 3.1 unter `/api/v1/openapi.json`, erzeugt aus den Zod-Schemata der Anwendung.                                                                                    |
| **Betrieb**           | Docker Swarm (Single-Node als Standard) mit Caddy, App, MariaDB, Updater und Backup-Dienst. Installation und Update mit `setup.sh` oder dem Web-Updater: signierte Releases, Backup, Migration, Rolling Update, automatisches Rollback. |

Oberfläche und Fehlermeldungen gibt es auf Deutsch und Englisch.

## Screens

**Adressen pflegen** – Netzeinstellungen und Gateways sind hier nur lesbar; die Tabelle zeigt
belegte Adressen, freie Abschnitte und DHCP-Bereiche:

![Netzseite mit Einstellungen, Gateways und Adresstabelle](docs/screenshots/netz-adressen.png)

**Netz bearbeiten** – erst die Prüfseite mit Differenz und Begründung speichert:

![Prüfseite von „Netz bearbeiten“ mit geänderten Feldern und Gateways](docs/screenshots/netz-bearbeiten-pruefung.png)

| Container mit freien Blöcken                                | Rasteransicht eines /24                               |
| ----------------------------------------------------------- | ----------------------------------------------------- |
| ![Container-Seite](docs/screenshots/container.png)          | ![Rasteransicht](docs/screenshots/netz-raster.png)    |
| **Übersicht**                                               | **VPN-Tunnel**                                        |
| ![Dashboard](docs/screenshots/uebersicht.png)               | ![VPN-Tunnel](docs/screenshots/vpn-tunnel.png)        |
| **Kundenportal: Übersicht**                                 | **Kundenportal: Netz**                                |
| ![Portal-Übersicht](docs/screenshots/portal-uebersicht.png) | ![Portal-Netzseite](docs/screenshots/portal-netz.png) |

Die Bilder zeigen die [Demodaten](docs/DEMO.md).

## Installation

Voraussetzungen: ein Linux-Server (Debian, Ubuntu oder RHEL-Familie) mit Docker, die Ports 80 und
443 und eine Domain.

```bash
curl -fsSLO https://github.com/getZorma/ipam/releases/latest/download/setup.sh
chmod +x setup.sh
sudo ./setup.sh install
```

`setup.sh` fragt Domain, TLS-Modus, Update-Kanal, optional SMTP und Entra ID ab, prüft die Signatur
des Releases und legt den ersten Administrator als lokales Konto an.

- **[docs/BETRIEB.md](docs/BETRIEB.md)** – Installation, Update per Web und Shell, Backup und
  Restore, Rollback, Entra ID, SMTP, TLS, Audit-Aufbewahrung, Fehlersuche.
- [docs/installation.md](docs/installation.md) – Referenz zu `setup.sh` (alle Optionen, Exit-Codes).
- [docs/betrieb/stack.md](docs/betrieb/stack.md) – Aufbau des Stacks (Dienste, Netze, Secrets).
- [docs/RELEASE.md](docs/RELEASE.md) – Releases bauen und signieren (für Maintainer).

## Entwicklung

Voraussetzungen: Node.js ≥ 24 (siehe `.node-version`), pnpm 12, Docker.

```bash
pnpm install
cp .env.example .env
pnpm dev:services        # MariaDB (3307), Mailpit (8025), Mock-OIDC (8090)
pnpm db:migrate          # Schema und Adressräume
pnpm db:seed:demo        # Demodaten und Konten je Rolle (docs/DEMO.md)
pnpm dev                 # http://localhost:3000
```

Anmelden mit einem der Demo-Konten, z. B. `superadmin@demo.example.test` – Passwort und alle
weiteren Konten stehen in [docs/DEMO.md](docs/DEMO.md). Mit `IPAM_DEV_AUTH=1` (Standard in
`.env.example`, nie in Produktion) bietet `/login` zusätzlich Entwicklungs-Akteure ohne Konto an.

| Befehl                               | Zweck                                                                            |
| ------------------------------------ | -------------------------------------------------------------------------------- |
| `pnpm lint`                          | ESLint und Architekturregeln (dependency-cruiser)                                |
| `pnpm typecheck`                     | TypeScript für App, Updater und Vertragspaket                                    |
| `pnpm test`                          | Unit- und Komponententests (ohne Docker)                                         |
| `pnpm test:integration`              | Integrationstests gegen echte MariaDB (Testcontainers oder `TEST_DATABASE_URL`)  |
| `pnpm test:security`                 | Sicherheits-Suite: Mandantentrennung, Gateway-Schutz, CSRF, Tokens, Updater      |
| `pnpm test:e2e`                      | Playwright mit echtem Login und eigenen Testdaten (startet Server und Datenbank) |
| `pnpm build`                         | Produktions-Build (`output: standalone`)                                         |
| `pnpm db:generate`                   | SQL-Migration aus dem Drizzle-Schema erzeugen                                    |
| `pnpm db:migrate` / `pnpm db:status` | Migrationen einspielen / Stand anzeigen                                          |
| `pnpm db:seed:demo`                  | Demodaten anlegen (idempotent, nur Entwicklung und Test)                         |
| `pnpm format`                        | Prettier                                                                         |

Definition of Done für jede Änderung:
`pnpm lint && pnpm typecheck && pnpm test && pnpm test:integration && pnpm build`.

### API

Jeder Endpunkt steht in `src/server/contracts/api-routes.ts`. Das OpenAPI-Dokument entsteht zur
Laufzeit aus den Zod-Schemata der Route Handler und ist für angemeldete Benutzer abrufbar:

```bash
curl -H "Authorization: Bearer ipam_pat_…" https://ipam.example.com/api/v1/openapi.json
```

API-Tokens erstellt jeder Benutzer unter „Konto und Sicherheit“; ein Token hat höchstens die Rechte
seines Benutzers.

### Aufbau

```
src/app/                  Next.js App Router: (auth) · (staff) · (portal) · (account) · api
src/components/           ui/ (shadcn), layout/, ipam/
src/lib/ip/               reine IP-Mathematik auf bigint (Browser + Server)
src/server/contracts/     DTOs, Zod-Schemata, Service-Interfaces – der gemeinsame Vertrag
src/server/authz/         Rollen, Rechte-Matrix, can(), Actor, Visibility
src/server/services/      Fachlogik: (actor, …) → prüft Recht + Scope, schreibt Audit
src/server/repo/          einzige Schicht mit Datenbankzugriff
src/server/db/            Drizzle-Schema, Client, Transaktionen
src/server/http/          withApi / authedAction, problem+json
src/server/openapi/       OpenAPI-Erzeugung aus den Schemata
drizzle/                  SQL-Migrationen inkl. Trigger
packages/updater-contract Zod-Schemata: Updater-API, Release-Manifest, Job-Journal
updater/                  ipamctl und Updater-Service
deploy/                   compose.dev.yml (Entwicklung), stack.yml (Produktion)
scripts/                  migrate, seed, create-admin, Demodaten, Release-CLI
tests/                    integration/ (MariaDB), e2e/ (Playwright), factories/
```

Regeln für Mitwirkende: [AGENTS.md](AGENTS.md) · Verträge: [docs/contracts/](docs/contracts/) ·
Planung: [docs/plan/](docs/plan/00-gesamtplan.md).

## Lizenz

Copyright © Zorma und Mitwirkende. Dieses Programm ist freie Software: Sie können es unter den
Bedingungen der GNU Affero General Public License, Version 3 oder (nach Ihrer Wahl) jeder
späteren Version, weitergeben und/oder ändern. Wer die Software verändert und weitergibt oder
als Netzwerkdienst für Dritte betreibt, muss die Änderungen veröffentlichen. Siehe [LICENSE](LICENSE).
