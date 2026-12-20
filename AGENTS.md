# Zorma IPAM – Regeln für Mitwirkende und Agenten

Verbindlich: [docs/plan/00-gesamtplan.md](docs/plan/00-gesamtplan.md) (sticht die Detailpläne A/B)
und [docs/ARBEITSPAKETE.md](docs/ARBEITSPAKETE.md) (wer besitzt welche Dateien).

## Grundregeln

1. **Nur im eigenen Dateibereich arbeiten.** Geteilte Dateien gehören AP-00 und werden nur über
   den Koordinator geändert: `package.json`, Lockfile, Konfigurationen im Root,
   `src/server/contracts/**`, `src/server/db/**`, `drizzle/**`,
   `src/server/authz/{roles,permissions,types}.ts`, `src/server/errors.ts`,
   `src/server/config/env.ts`, `src/server/repo/{base,rows,gateway-address-repo,system-state-repo}.ts`,
   `src/navigation/**`, `src/i18n/{config,request}.ts`, `src/i18n/messages/*/{index.ts,nav.json,errors.json}`,
   `tests/setup/**`, `tests/factories/**`, `packages/updater-contract/**`. Änderungswünsche im
   Abschlussbericht nennen, nicht selbst einbauen.
2. **Schichten:** `app/` → `server/services` → `server/repo` → `server/db`. Seiten, Route Handler,
   Server Actions und Komponenten greifen nie auf Repos oder DB zu. `pnpm lint` prüft das.
3. **Jede Service-Funktion** beginnt mit `(actor, …)`, lädt das Objekt mit `Visibility`
   (nicht sichtbar ⇒ `NotFoundError`), prüft mit `can()`/`requirePermission()` am geladenen Objekt
   (nicht erlaubt ⇒ `ForbiddenError`) und schreibt den Audit-Eintrag in derselben Transaktion.
   IDs und Mandant aus dem Client werden nie übernommen.
4. **Einstiegspunkte nur über Wrapper:** `withApi`/`publicApi` für `route.ts`, `authedAction`/
   `publicAction` für `'use server'`-Dateien (`@/server/http`). Jeder Endpunkt steht in
   `src/server/contracts/api-routes.ts`.
5. **Gateways** ändert ausschließlich `networkService.createNetwork()/editNetwork()`. Die
   Adresspflege lehnt Gateway-Zeilen immer ab (409 `gateway_protected`) – auch für Superadmin.
6. **Keine VRFs.** Jede IP und jedes Netz existiert einmal. Strukturänderungen sperren zuerst den
   Adressraum (`lockAddressSpace(tx, family)`), dann die Netzzeile, dann die Adresse.
7. **MariaDB über Drizzle:** kein `RETURNING` (stattdessen `.$returningId()`), keine
   Relational-Queries mit `with` (LATERAL), Zeiten in UTC, JSON als Text + `JSON_VALID`.
8. **DTOs je Zielgruppe:** Staff-Akteure erhalten Staff-DTOs, Kundenakteure Kunden-DTOs ohne
   interne Felder. Dates als ISO-Strings, IPs als kanonischer Text.
9. **Texte** stehen in `src/i18n/messages/{de,en}/<bereich>.json` – Deutsch und Englisch mit
   identischen Schlüsseln. Fehlermeldungen an Benutzer über den Fehlercode (`errors.json`).
10. **Stubs** werfen `not implemented: AP-xx`. Wer ein Paket umsetzt, ersetzt die Stub-Datei;
    Export-Namen und Typen bleiben.

## Definition of Done

`pnpm lint && pnpm typecheck && pnpm test && pnpm test:integration && pnpm build` sind grün;
Rechte sind serverseitig geprüft und mit Tests je Rolle abgedeckt; keine Änderungen außerhalb des
eigenen Dateibereichs.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
