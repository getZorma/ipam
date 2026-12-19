<img src="public/icon.svg" width="64" height="64" alt="">

# Zorma IPAM

IP-Adressverwaltung (IPAM) für Betreiber mit Kundenportal – Open Source unter
[AGPL-3.0-or-later](LICENSE).

- **Prefix-Hierarchie** für IPv4 und IPv6: Container und Netze, Überlappungsprüfung, nächstes
  freies Netz, Aufteilen, Papierkorb. Jede IP und jedes Netz existiert systemweit genau einmal.
- **Netze** mit VLAN, DNS, DHCP-Bereichen und 0..n Gateways (primary, VRRP-/HSRP-VIP, Router).
  Änderungen nur über den eigenen Vorgang „Netz bearbeiten“ mit Differenzansicht und Begründung.
- **IP-Adressen**: reserviert, vergeben, Gateway, DHCP – „frei“ wird immer berechnet.
- **Kunden** mit eigenem Portal: Kunden pflegen ihre Adressen, Netzeinstellungen und Gateways
  sehen sie nur lesend.
- **Rechte**: 6 feste Rollen mit Scope global, Standort oder Kunde.
- **Anmeldung**: lokale Konten (immer verfügbar, optional TOTP-2FA), optional Entra ID (M365).
- **Betrieb**: Docker Swarm, signierte Releases, Web-Updater und `setup.sh` mit Backup,
  Migration und automatischem Rollback.

> **Stand:** Fundament (AP-00). Verträge, Datenbankschema, Rechte-Matrix und App-Gerüst stehen;
> die Fachfunktionen entstehen in den Arbeitspaketen aus
> [docs/ARBEITSPAKETE.md](docs/ARBEITSPAKETE.md). Planung: [docs/plan/](docs/plan/00-gesamtplan.md).

## Entwicklung starten

Voraussetzungen: Node.js ≥ 24 (siehe `.node-version`), pnpm 12, Docker.

```bash
pnpm install
cp .env.example .env
pnpm dev:services        # MariaDB (3307), Mailpit (8025), Mock-OIDC (8090)
pnpm db:migrate          # Schema + Seed der Adressräume, gibt SCHEMA_VERSION aus
pnpm dev                 # http://localhost:3000
```

Bis die Anmeldung fertig ist (AP-B1), wählt man unter `/login` einen Entwicklungs-Akteur
(`IPAM_DEV_AUTH=1`, nie in Produktion).

## Befehle

| Befehl                               | Zweck                                                                           |
| ------------------------------------ | ------------------------------------------------------------------------------- |
| `pnpm lint`                          | ESLint und Architekturregeln (dependency-cruiser)                               |
| `pnpm typecheck`                     | TypeScript für App, Updater und Vertragspaket                                   |
| `pnpm test`                          | Unit- und Komponententests (ohne Docker)                                        |
| `pnpm test:integration`              | Integrationstests gegen echte MariaDB (Testcontainers oder `TEST_DATABASE_URL`) |
| `pnpm test:e2e`                      | Playwright (braucht `pnpm dev:services` und `pnpm db:migrate`)                  |
| `pnpm build`                         | Produktions-Build (`output: standalone`)                                        |
| `pnpm db:generate`                   | SQL-Migration aus dem Drizzle-Schema erzeugen                                   |
| `pnpm db:migrate` / `pnpm db:status` | Migrationen einspielen / Stand anzeigen                                         |
| `pnpm format`                        | Prettier                                                                        |

## Aufbau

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
drizzle/                  SQL-Migrationen inkl. Trigger
packages/updater-contract Zod-Schemata: Updater-API, Release-Manifest, Job-Journal
updater/                  ipamctl und Updater-Service
deploy/                   compose.dev.yml (Entwicklung), stack.yml (Produktion)
tests/                    integration/ (MariaDB), e2e/ (Playwright), factories/
```

Verträge und Regeln für Mitwirkende: [AGENTS.md](AGENTS.md),
[docs/contracts/](docs/contracts/).

## Lizenz

Copyright © Zorma und Mitwirkende. Dieses Programm ist freie Software: Sie können es unter den
Bedingungen der GNU Affero General Public License, Version 3 oder (nach Ihrer Wahl) jeder
späteren Version, weitergeben und/oder ändern. Wer die Software verändert und weitergibt oder
als Netzwerkdienst für Dritte betreibt, muss die Änderungen veröffentlichen. Siehe [LICENSE](LICENSE).
