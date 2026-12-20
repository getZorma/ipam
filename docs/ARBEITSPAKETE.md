# Arbeitspakete – Welle 1 und 2

Stand: Fundament AP-00 · Grundlage der Aufträge an die parallel arbeitenden Agenten.
Verbindlich bleibt [plan/00-gesamtplan.md](plan/00-gesamtplan.md); die Detailpläne
[A](plan/A-kern-datenmodell-rechte.md) und [B](plan/B-auth-vpn-deployment.md) beschreiben die
Fachlogik je Paket. Dieses Dokument legt fest, **wem welche Dateien gehören**, welche
Vertrags-Stubs ein Paket implementiert, wovon es abhängt und woran es gemessen wird.

---

## 0. Für alle Pakete

### 0.1 Start

```bash
pnpm install
cp .env.example .env
pnpm dev:services && pnpm db:migrate
pnpm dev                              # Akteur unter /login wählen (Dev-Attrappe)
pnpm lint && pnpm typecheck && pnpm test && pnpm test:integration && pnpm build
```

Integrationstests starten ihre MariaDB selbst (Testcontainers). Schneller gegen die
Dev-Datenbank: `TEST_DATABASE_URL=mysql://root:root@127.0.0.1:3307/ pnpm test:integration`.
Jede Testdatei bekommt eine eigene, frisch migrierte Datenbank.

Parallele Worktrees auf einem Rechner: Die Dev-Dienste laufen nur einmal (Compose-Projekt
`ipam-dev`) und werden geteilt – das Schema ist eingefroren, also unkritisch. Für
Integrationstests die geteilte Instanz über `TEST_DATABASE_URL` verwenden (jede Testdatei legt
ihre eigene Datenbank `ipam_t_<zufall>` an) statt je Agent einen eigenen Container zu starten.
Dev-Server und Playwright brauchen je Worktree einen eigenen Port (`pnpm dev -p <port>`,
`E2E_PORT=<port> pnpm test:e2e`).

### 0.2 Geteilte Dateien (Besitzer AP-00, Änderungen nur über den Koordinator)

| Bereich        | Dateien                                                                                                                                                                                                                     |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Projekt        | `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `tsconfig.json`, `next.config.ts`, `eslint.config.mjs`, `.dependency-cruiser.cjs`, `vitest.config.ts`, `playwright.config.ts`, `drizzle.config.ts`, `.env.example` |
| Datenbank      | `src/server/db/**`, `drizzle/**`, `scripts/migrate.mjs`, `scripts/seed.mjs`, `scripts/lib/**`                                                                                                                               |
| Verträge       | `src/server/contracts/**`, `packages/updater-contract/**`, `docs/contracts/**`                                                                                                                                              |
| Rechte         | `src/server/authz/{roles,permissions,types}.ts`, `src/server/errors.ts`                                                                                                                                                     |
| Repo-Grundlage | `src/server/repo/{base,rows,gateway-address-repo,system-state-repo}.ts`, `src/server/services/{system-state,index}.ts`                                                                                                      |
| Konfiguration  | `src/server/config/env.ts`, `src/server/log.ts`, `src/server/scheduler/{index,types}.ts`, `src/server/mocks/**`                                                                                                             |
| Oberfläche     | `src/navigation/**`, `src/i18n/{config,request,types.d}.ts`, `src/i18n/messages/*/{index.ts,nav.json,errors.json}`, `src/components/layout/slots/index.ts`                                                                  |
| Tests          | `tests/setup/**`, `tests/factories/**`, `tests/unit/{api-routes,i18n,contracts,fixtures,auth-helpers,ui-smoke}.test.*`, `tests/integration/{schema,repo-base,migrate,system-state}.test.ts`                                 |

Braucht ein Paket dort eine Änderung (neues Feld im DTO, neue Spalte, neuer Fehlercode, neue
Abhängigkeit, neuer Navigationseintrag): **nicht selbst ändern**, sondern im Abschlussbericht
unter „Änderungswünsche an geteilten Dateien“ mit genauem Diff-Vorschlag nennen. Bis zur
Entscheidung lokal im eigenen Bereich überbrücken.

### 0.3 Was AP-00 bereits funktionsfähig liefert

Damit alle Pakete sofort gegen echte Bausteine arbeiten, sind diese Teile mehr als Stubs:

| Baustein                   | Datei                                                                                                                                                                    | Hinweis                                                                 |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| Schema, Migration, Trigger | `src/server/db/schema/**`, `drizzle/`                                                                                                                                    | gegen MariaDB 10.11 und 11.8 verifiziert                                |
| Transaktionen, Sperre      | `withTx()`, `lockAddressSpace()` in `src/server/db/tx.ts`                                                                                                                | Wiederholung bei Deadlock/Lock-Timeout                                  |
| Trigger-Kontext            | `withNetworkEditContext()`                                                                                                                                               | nur AP-07/AP-08 (dependency-cruiser)                                    |
| DB-Fehler → Fehlerklassen  | `mapDbError()` in `src/server/db/errors.ts`                                                                                                                              | u. a. `gateway_protected`, `duplicate`                                  |
| IP-Grundfunktionen         | `src/lib/ip/core.ts`, `mac.ts`                                                                                                                                           | Parsen, Formatieren, Bytes, Masken, Enthaltensein, Kandidaten-Vorfahren |
| Rechteprüfung              | `can()`, `requirePermission()`, `listPermissions()`                                                                                                                      | Grundfassung, Besitzer AP-02                                            |
| Sichtbarkeit               | `visibilityFor()`, `systemVisibility()`, `src/server/repo/visibility-filters.ts`                                                                                         | Grundfassung, Besitzer AP-02                                            |
| Lese-/Sperrfunktionen      | `readDb`, `findPrefix`, `lockPrefix`, `findAddress`, `lockAddress`, `findAddressesByValue`, `findSite`, `findCustomer`, `bumpPrefixVersion` in `src/server/repo/base.ts` | eingefroren                                                             |
| Gateway-Adresszeilen       | `insertGatewayAddress`, `promoteToGateway`, `demoteGateway`                                                                                                              | eingefroren, nur AP-08                                                  |
| Audit schreiben            | `audit.record()`, `audit.diff()`, `audit.snapshot()`                                                                                                                     | Grundfassung, Besitzer AP-03                                            |
| Wrapper                    | `withApi`, `publicApi`, `authedAction`, `publicAction` in `src/server/http/wrappers.ts`                                                                                  | Grundfassung, Besitzer AP-02/B1                                         |
| Step-up                    | `requireRecentAuth()`                                                                                                                                                    | vollständig                                                             |
| Systemzustand              | `systemStateService`                                                                                                                                                     | eingefroren                                                             |
| Dev-Anmeldung              | `src/server/auth/dev-auth.ts`, `/api/dev/login`                                                                                                                          | bleibt bis Welle 3                                                      |
| Test-Factories             | `tests/factories`                                                                                                                                                        | `staffActor`, `customerActor`, `createTenantFixture()` …                |

Alles andere sind **Vertrags-Stubs**: Sie haben den endgültigen Typ und werfen
`not implemented: AP-xx`. Wer ein Paket umsetzt, ersetzt den Inhalt der Stub-Datei; Export-Name
und Typ bleiben. Statt einer Datei `services/<name>.ts` ist auch ein Verzeichnis
`services/<name>/index.ts` zulässig.

### 0.4 Konventionen

- **Service-Funktion:** `(actor, …)` → Objekt mit `Visibility` laden (`null` ⇒ `NotFoundError`)
  → `requirePermission(actor, recht, { siteId, customerId })` am geladenen Objekt
  (⇒ `ForbiddenError`) → Fachregeln → Schreiben + `audit.record()` in **einer** `withTx()`.
- **Repo:** einzige Schicht mit Drizzle-Zugriff. Services importieren weder Schema noch Client;
  für Lesezugriffe außerhalb einer Transaktion reichen sie `readDb()` (aus `repo/base.ts`) an
  die Repo-Funktionen weiter, geschrieben wird immer in `withTx()`. Lesende Funktionen verlangen ein
  `Visibility`-Argument und binden den passenden Filter aus `visibility-filters.ts` ein. Dateien:
  `src/server/repo/<name>-repo.ts`. Auth-Repos liegen unter `src/server/repo/auth/`.
- **DTO:** Mapper `toStaffDto`/`toCustomerDto` im Service-Paket; Rückgabetyp über `DtoFor<A, S, C>`
  (`actor.type` entscheidet). Kunden-DTOs müssen das strikte Kunden-Schema bestehen
  (`schema.strict().parse(dto)` in den Tests).
- **Route Handler:** Datei existiert bereits als Platzhalter (`notImplementedRoute`). Ersetzen
  durch `withApi({ permission, params, query, body }, handler)`. Rechte und Besitzer stehen in
  `src/server/contracts/api-routes.ts`. Dynamische Segmente heißen immer `[id]`.
- **Server Actions:** `'use server'`-Datei `actions.ts` neben der Seite, nur
  `authedAction(...)`-Exporte, Rückgabe `ActionResult<T>`; Aufruf mit einfachem Objekt.
- **Versionierte Objekte:** `version` im Body oder `If-Match`; Konflikt ⇒ `VersionConflictError`.
- **Paginierung:** Keyset mit `buildPage()`/`decodeCursor()` aus `src/server/http/pagination.ts`.
- **Seiten:** `(staff)` lädt mit `requireStaffPage()`, `(portal)` mit `requirePortalPage()`,
  Daten nur über Services. Datenseiten sind dynamisch (kein gemeinsamer Cache für Mandantendaten).
- **Texte:** eigene Namespace-Datei in `src/i18n/messages/{de,en}/` – beide Sprachen mit
  identischen Schlüsseln (Test `tests/unit/i18n.test.ts`).
- **Tests:** Unit-Tests bei den Dateien (`*.test.ts`), Komponententests `*.test.tsx`,
  Integrationstests unter `tests/integration/<paket>/`.

### 0.5 Mock-Strategie der UI-Pakete

> **Stand Welle 3:** erledigt. `withMockFallback`, `src/server/mocks/**`, die `_mocks/`-Verzeichnisse
> und der Schalter `IPAM_UI_MOCKS` sind entfernt; alle Seiten und Actions rufen die echten Services
> auf. Für Entwicklung und E2E gibt es stattdessen Demodaten (`pnpm db:seed:demo`,
> [DEMO.md](DEMO.md)). Der folgende Abschnitt beschreibt den Zustand während Welle 1 und 2.

Seiten und Actions rufen **immer den echten Service** auf. Solange dessen Paket nicht gemergt
ist, wirft der Stub `NotImplementedError`; mit `IPAM_UI_MOCKS=1` liefert dann
`withMockFallback(real, mock)` (`src/server/mocks/fallback.ts`) Mock-Daten:

```ts
const tree = await withMockFallback(
  () => prefixService.children(actor, null, { withUsage: true }),
  () => mockPrefixes.filter((p) => p.parentId === null),
);
```

- Gemeinsame Fixtures in DTO-Form: `src/server/mocks/fixtures.ts` (entspricht
  `createTenantFixture()`). Eigene Fixtures legt jedes UI-Paket in `_mocks/` in seinem
  Seitenverzeichnis ab.
- Schreibende Actions geben im Mock-Modus ein plausibles Ergebnis zurück und zeigen einen
  Hinweis „Mock“. Ohne `IPAM_UI_MOCKS` erscheint der Fehler `not_implemented`.
- Nach dem Merge der Services greift automatisch die echte Implementierung. Welle 3 entfernt
  alle `withMockFallback(`-Aufrufe und `_mocks/`-Verzeichnisse.
- Komponenten sind von der Datenquelle unabhängig: Sie erhalten DTOs und `capabilities` als
  Props und werden mit Fixtures getestet (`*.test.tsx`).
- UI-Pakete, die vor dem Merge von AP-05 starten, verwenden `@/components/ui/*` direkt und
  übernehmen die gemeinsamen Bausteine (`DataTable`, Formularmuster, `IpInput`) nach dessen Merge.

Service-Pakete, die einen noch nicht gemergten Service aufrufen (z. B. AP-04 →
`sessionService`), mocken ihn in ihren Tests mit `vi.spyOn(modul, …)` bzw. `vi.mock(…)`.

### 0.6 Layout-Slots, Scheduler-Jobs, i18n-Dateien

| Datei                                                                   | Besitzer |
| ----------------------------------------------------------------------- | -------- |
| `src/components/layout/slots/global-search.tsx`                         | AP-15    |
| `…/slots/update-banner.tsx`                                             | AP-B8    |
| `…/slots/maintenance-banner.tsx`, `…/slots/user-menu.tsx`               | AP-B1    |
| `…/slots/customer-switcher.tsx`                                         | AP-14    |
| `…/slots/reauth-dialog.tsx`                                             | AP-B3    |
| `src/server/scheduler/jobs/session-cleanup.ts`, `rate-limit-cleanup.ts` | AP-B1    |
| `src/server/scheduler/jobs/update-check.ts`                             | AP-B8    |
| `src/server/scheduler/jobs/audit-retention.ts`                          | AP-03    |
| `src/server/scheduler/jobs/import-expiry.ts`                            | AP-16    |

| Messages-Datei (`de` und `en`)                                   | Besitzer                                   |
| ---------------------------------------------------------------- | ------------------------------------------ |
| `common.json`                                                    | AP-05                                      |
| `nav.json`, `errors.json`                                        | AP-00 (Koordinator)                        |
| `auth.json`                                                      | AP-B1                                      |
| `account.json`                                                   | AP-B3                                      |
| `adminAuth.json`                                                 | AP-B2                                      |
| `dashboard.json`, `search.json`                                  | AP-15                                      |
| `sites.json`, `vlans.json`, `customers.json`, `assignments.json` | AP-13                                      |
| `prefixes.json`                                                  | AP-11                                      |
| `networks.json`, `addresses.json`                                | AP-12                                      |
| `users.json`                                                     | AP-06 (Rollen-/Scope-Namen sind vorbelegt) |
| `audit.json`                                                     | AP-03                                      |
| `importExport.json`                                              | AP-16                                      |
| `portal.json`                                                    | AP-14                                      |
| `system.json`                                                    | AP-B8                                      |
| `vpn.json`                                                       | AP-B4                                      |

---

## 1. Zuordnung

| Agent         | Pakete (in Reihenfolge)          | Branch-Präfix                                            |
| ------------- | -------------------------------- | -------------------------------------------------------- |
| Fable 5.2 #1  | AP-07 → AP-08                    | `ap/07-prefix`, `ap/08-network`                          |
| Fable 5.2 #2  | AP-02 + AP-B1 (→ Welle 3: AP-17) | `ap/02-authz-b1-auth`                                    |
| Opus 5.5 #1   | AP-01 → AP-09                    | `ap/01-ip`, `ap/09-address`                              |
| Opus 5.5 #2   | AP-03 → AP-10                    | `ap/03-audit`, `ap/10-assignment`                        |
| Opus 5.5 #3   | AP-B2 → AP-B3                    | `ap/b2-entra`, `ap/b3-account`                           |
| Opus 5.5 #4   | AP-B6                            | `ap/b6-updater`                                          |
| Opus 5.5 #5   | AP-B4 → AP-15                    | `ap/b4-vpn`, `ap/15-search-stats`                        |
| Sonnet 5.5 #1 | AP-05 → AP-11                    | `ap/05-ui-base`, `ap/11-ui-prefix`                       |
| Sonnet 5.5 #2 | AP-12 → AP-14                    | `ap/12-ui-network`, `ap/14-portal`                       |
| Sonnet 5.5 #3 | AP-04 → AP-13 → AP-06            | `ap/04-stammdaten`, `ap/13-ui-stammdaten`, `ap/06-users` |
| Sonnet 5.5 #4 | AP-B5 → AP-B7                    | `ap/b5-stack`, `ap/b7-setup`                             |
| Sonnet 5.5 #5 | AP-16 → AP-B8 → AP-B9            | `ap/16-csv`, `ap/b8-updater-ui`, `ap/b9-ci`              |

Empfohlene Merge-Reihenfolge (früh mergen entlastet die anderen): AP-01 → AP-02/B1 → AP-03 →
AP-05 → AP-04 → AP-07 → AP-09 → AP-08 → AP-10 → übrige.

---

## 2. Pakete Plan A

### AP-01 – IP-Bibliothek

- **Besitzt:** `src/lib/ip/**`.
- **Implementiert:** alle Funktionen in `algorithms.ts` – `usableRange`, `usableSize`,
  `isReservedHostAddress`, `alignUp`, `findFreeBlocks`, `nextFreePrefixes`, `splitPrefix`,
  `rangeToPrefixes`, `freeRanges`, `nextFreeAddresses`, `classifySearchInput`. Härtet `core.ts`
  (Grundfassung aus AP-00) und `mac.ts`.
- **Abhängig von:** nichts.
- **Mocks:** keine.
- **Akzeptanz:**
  - Signaturen und Semantik der Doc-Kommentare unverändert; kein `not implemented` mehr.
  - Property-Tests mit `fast-check`: Parsen ∘ Formatieren = Identität (RFC 5952 kanonisch);
    `toBytes`/`fromBytes` verlustfrei und byteweise Sortierung = numerische Sortierung;
    `candidateAncestors` enthält genau die enthaltenden Blöcke; `findFreeBlocks` ist disjunkt,
    ausgerichtet, minimal und füllt mit den Kindern den Container lückenlos; `nextFreePrefixes`
    überlappt kein Kind (first_fit und best_fit); `splitPrefix` zerlegt lückenlos, wirft über
    `limit`; `nextFreeAddresses` überspringt belegte Adressen, DHCP-Bereiche und reservierte
    Adressen (IPv4 /31, /32 und IPv6 /127, /128 vollständig nutzbar).
  - Strikte Eingaben (A §1.1): keine IPv4-Kurz-/Oktalformen, keine Zone-IDs, keine
    IPv4-mapped-Adressen, Host-Bits = 0.
  - Aufwand: `nextFreeAddresses` O(belegte Adressen) – Test mit /64 und 100 000 belegten Adressen.
  - Regel `ip-lib-is-pure` bleibt grün (keine Server-/Node-Abhängigkeit).

### AP-02 – Authz-Kern

- **Besitzt:** `src/server/authz/{can,visibility,actor,index}.ts`, `src/server/http/**`
  (gemeinsam mit B1, selber Agent), `src/server/repo/visibility-filters.ts`,
  `src/server/repo/role-assignment-repo.ts`, `tests/integration/authz/**`, `tests/matrix/**`.
- **Implementiert:** `loadActor()` (Rollen aus `role_assignments`, nur zu `userType` passende
  Grants, gelöschte Standorte/Kunden ausgefiltert). Härtet `can()`, `visibilityFor()`, die
  Sichtbarkeitsfilter und die Wrapper.
- **Abhängig von:** AP-00. `getAuthContext()` liefert der eigene B1-Teil.
- **Mocks:** Dev-Attrappe bis B1 steht.
- **Akzeptanz:**
  - Matrix-Testgenerator `tests/matrix/`: erzeugt aus `PERMISSION_MATRIX` je Zelle einen Test und
    stellt Hilfen bereit, mit denen Service-Pakete ihre Funktionen je Rolle prüfen
    (`describeMatrix(permission, (actor, expectAllowed) => …)`).
  - Scope-Tests: Standort-Scope (schreiben nur eigener Standort, lesen zusätzlich standortlos),
    Kunden-Scope, Reseller, `readonly` mit Kunden-Scope, API-Token (Schnittmenge, Read-only,
    `tokenForbidden`).
  - Statischer Test: jede `route.ts` und jede `'use server'`-Datei exportiert nur
    Wrapper-Ergebnisse (`wrapperKind()`), Ausnahme Route-Segment-Konfiguration.
  - Test je Route × Rolle aus `API_ROUTES`: erwarteter Status der Grobprüfung (401/403/…).
  - `Visibility` lässt sich außerhalb von `visibility.ts` nicht erzeugen (Typtest).

### AP-03 – Audit

- **Besitzt:** `src/server/audit/**`, `src/server/services/audit.ts`,
  `src/server/repo/audit-repo.ts`, `src/app/api/v1/audit/**`,
  `src/app/api/v1/{prefixes,networks,addresses,customers}/[id]/history/route.ts`,
  `src/app/(staff)/audit/**`, `src/components/ipam/history/**`,
  `src/server/scheduler/jobs/audit-retention.ts`, `audit.json`, `tests/integration/audit/**`.
- **Implementiert:** `auditService` (`search`, `history`, `recent`); härtet `record()` und
  `buildDiff()` (Listen, verschachtelte Werte, Feldfilter); Komponente `HistoryList` für
  Objektverläufe (wird von AP-12, AP-13, AP-14 eingebunden); Aufbewahrungs-Löschlauf.
- **Abhängig von:** AP-00; Objekt-Sichtbarkeit über `src/server/repo/base.ts`.
- **Mocks:** keine.
- **Akzeptanz:**
  - `history()` liefert 404, wenn das Objekt für den Akteur nicht sichtbar ist.
  - Kundensicht: nur Einträge zu eigenen Objekten; interne Akteure erscheinen als „Betreiber“;
    keine internen Felder im Diff (`internalNote`, `staffLocked`, `reason`, IP, Request-ID).
  - Netz-Verlauf umfasst `prefix`- und `network`-Einträge.
  - `search()` nur mit `audit.read`; Filter und Keyset-Paginierung über die Indizes.
  - Secrets erscheinen nie im Diff (`AUDIT_REDACTED_FIELDS`).
  - Löschlauf beachtet `AUDIT_RETENTION_DAYS` und nutzt `@ipam_audit_purge` – Hinweis: der
    App-DB-Benutzer hat kein DELETE-Recht auf `audit_log`; Abstimmung mit AP-B5 (siehe §5).

### AP-04 – Stammdaten

- **Besitzt:** `src/server/services/{site,vlan,customer}.ts`,
  `src/server/repo/{site,vlan,customer}-repo.ts`, `src/app/api/v1/sites/**`,
  `src/app/api/v1/vlans/**`, `src/app/api/v1/customers/route.ts`,
  `src/app/api/v1/customers/[id]/route.ts`, `src/app/api/v1/customers/[id]/restore/route.ts`,
  `tests/integration/stammdaten/**`.
- **Implementiert:** `siteService`, `vlanService`, `customerService` vollständig.
- **Abhängig von:** AP-00 (Grundfassungen von `can`, `Visibility`, `audit.record`).
  `customerService.update` mit `status = 'suspended'` ruft `sessionService.revokeAllForCustomer()`.
- **Mocks:** `sessionService` in Tests per `vi.spyOn`.
- **Akzeptanz:**
  - Soft-Delete + Wiederherstellen; Code/Kundennummer nach dem Löschen wieder vergebbar.
  - Löschen abgelehnt, solange Abhängigkeiten bestehen (Standort: Prefixe/VLANs/Tunnel;
    VLAN: Netze; Kunde: Zuweisungen).
  - Matrix: Zeilen 1–3, 18, 19 und E2 je Rolle; Netzadmin mit Standort-Scope ändert keine
    Standorte (Zeile 2), aber VLANs des eigenen Standorts.
  - Kundenakteure: `customerService.get` nur eigener Mandant, DTO ohne `internalNote`,
    `status`, `require2fa`; fremder Kunde ⇒ 404. Standorte/VLANs ⇒ 403.
  - Jede Änderung schreibt einen Audit-Eintrag mit Diff.

### AP-05 – UI-Grundlage

- **Besitzt:** `src/app/layout.tsx`, `src/app/globals.css`,
  `src/app/{not-found,error,global-error,loading}.tsx`, `src/app/(staff)/layout.tsx`,
  `src/app/(portal)/portal/layout.tsx`, `src/app/(account)/account/layout.tsx`,
  `src/components/layout/**` (ohne Inhalte der `slots/*.tsx`), `src/components/providers.tsx`,
  `src/components/common/**`, `src/components/ui/**`, `src/hooks/**`, `src/lib/utils.ts`,
  `src/lib/client/**`, `common.json`.
- **Implementiert:** Seitenrahmen Staff/Portal mit shadcn `Sidebar` aus `STAFF_NAV`/`PORTAL_NAV`
  (aktiver Eintrag, mobil, Hell-/Dunkelmodus, Sprachumschalter über Cookie `ipam_locale`);
  gemeinsame Bausteine unter `src/components/common/`: `PageHeader`, `DataTable` (TanStack Table,
  Keyset-Paginierung, optional virtualisiert), Formularmuster für react-hook-form + Zod inkl.
  Abbildung von `ProblemDetails.errors` auf Felder, `useServerAction()` (führt `ServerAction`
  aus, Toast, Fehlertext aus `errors.json`, reicht `reauth_required` an den Step-up-Dialog),
  `IpInput`/`CidrInput` (Validierung über `@/lib/ip`), `ConfirmDialog`, Leer-/Fehler-/Ladezustände.
- **Abhängig von:** AP-00.
- **Mocks:** keine (reine UI).
- **Akzeptanz:**
  - Die Slots bleiben an ihren Positionen und werden nicht inhaltlich verändert.
  - Navigation ausschließlich aus `src/navigation` (gefiltert mit `filterNav`).
  - Komponententests für `DataTable`, `IpInput`, Formular-Fehlerabbildung, `useServerAction`.
  - Tastaturbedienbar, sichtbarer Fokus, Kontraste in Hell und Dunkel.
  - `tests/e2e/smoke.spec.ts` bleibt grün (Rollen-Navigation, Zielgruppentrennung).
  - Neue shadcn-Komponenten nur ohne neue npm-Abhängigkeit; sonst Änderungswunsch.

### AP-06 – Benutzer und Rollen

- **Besitzt:** `src/server/services/user.ts`, `src/server/repo/user-repo.ts`,
  `src/app/api/v1/users/**`, `src/app/api/v1/me/route.ts`,
  `src/app/api/v1/customers/[id]/users/route.ts`, `src/app/(staff)/admin/users/**`,
  `src/app/(portal)/portal/users/**`, `users.json`, `tests/integration/users/**`.
- **Implementiert:** `userService` vollständig.
- **Abhängig von:** AP-02, AP-03, AP-05; `accountService.createInvite()` (AP-B3),
  `sessionService.revokeAllForUser()` (AP-B1).
- **Mocks:** `accountService`/`sessionService` per `vi.spyOn`; Seiten mit `withMockFallback`.
- **Akzeptanz:**
  - Kombinationsregeln ausschließlich über `isValidRoleScope()`; Verstoß ⇒ 409 `invalid_role_scope`.
  - Der letzte aktive lokale Superadmin lässt sich weder löschen, deaktivieren noch entrechten
    (`last_superadmin`).
  - Rollen mit `source = 'entra_*'` sind nicht änderbar (`managed_by_entra`).
  - Kunde-Admin: nur Benutzer des eigenen Kunden, nur Rollen KA/KB/RO; fremder Kunde ⇒ 404.
  - Operator verwaltet keine Benutzer (Zeile 20); nur Superadmin verwaltet Betreiber (Zeile 21).
  - Deaktivieren/Rollenänderung beendet die Sessions des Benutzers.
  - `GET /api/v1/me` liefert `MeDto` (Rollen, Rechte, betreute Kunden).

### AP-07 – Prefix-Service

- **Besitzt:** `src/server/services/prefix.ts`, `src/server/repo/prefix-repo.ts`,
  `src/app/api/v1/prefixes/route.ts`, `src/app/api/v1/prefixes/[id]/route.ts`,
  `src/app/api/v1/prefixes/[id]/{restore,children,free,next-free,allocate,split,usage}/route.ts`,
  `tests/integration/prefix/**`.
- **Implementiert:** `prefixService` vollständig (A §1.3, §1.4, §3.1, §3.3).
- **Abhängig von:** AP-01 (`findFreeBlocks`, `nextFreePrefixes`, `splitPrefix`), AP-02, AP-03.
  `allocate()` ruft `networkService.createNetwork()` (AP-08, selber Agent).
- **Mocks:** Bis AP-01 gemergt ist, dessen Branch einmischen oder die drei Funktionen in Tests
  mit `vi.mock('@/lib/ip')` ersetzen.
- **Akzeptanz:**
  - Erste Anweisung jeder Strukturänderung: `lockAddressSpace(tx, family)`; danach erst lesen.
  - Elternsuche per Punktabfrage über `candidateAncestors` (kein Bereichsscan); Vorfahr darf kein
    Netz sein; bestehende Prefixe innerhalb eines neuen Containers werden umgehängt; Kinder
    erben den Standort (`prefix_site_mismatch`) und `effective_customer_id` des Elternteils.
  - Löschen: Container – Kinder rücken auf; Netz – nur ohne Adressen (außer Gateways) und ohne
    Kundenzuweisung, Snapshot von Einstellungen/Gateways ins Audit, Gateway-Zeilen entfernt
    (über `withNetworkEditContext`). Wiederherstellen prüft Überlappung neu und schlägt die
    Gateways aus dem Snapshot vor.
  - `nextFree` ohne Sperre, `allocate` wiederholt die Suche unter Sperre (`prefix_exhausted`).
  - `split`: höchstens 1024 Kinder, `dryRun` listet Konflikte, Gateways bleiben im passenden Kind.
  - Nebenläufigkeit: 20 parallele `allocate` auf denselben Container ⇒ keine Überlappung, keine
    Duplikate; parallele überlappende `createContainer` ⇒ genau einer gewinnt.
  - Matrix: Zeilen 4, 5, 14, 15 je Rolle; Mandantentest (Kunde B gegen Objekte von Kunde A ⇒ 404).
  - Auslegung: einige 10 000 Prefixe – Listen und Baum über Indizes (EXPLAIN im Test für die
    Elternsuche).

### AP-08 – Netz bearbeiten

- **Besitzt:** `src/server/services/network.ts`, `src/server/repo/network-repo.ts`,
  `src/app/api/v1/networks/route.ts`, `src/app/api/v1/networks/[id]/route.ts`,
  `src/app/api/v1/networks/[id]/settings/**`, `tests/integration/network/**`.
- **Implementiert:** `networkService` (`get`, `createNetwork`, `previewEdit`, `editNetwork`).
- **Abhängig von:** AP-01 (`isReservedHostAddress`, `usableRange`), AP-02, AP-03, AP-07
  (Einfügen des Prefix in die Hierarchie), `src/server/repo/gateway-address-repo.ts` (AP-00).
- **Mocks:** keine weiteren (Adresszeilen der Gateways schreibt die eingefrorene Repo-Funktion).
- **Akzeptanz:**
  - Ablauf A §2.3 in einer Transaktion: Recht → Netzzeile sperren + `version` → Zielzustand
    validieren → Gateway-Differenz → DHCP/DNS ersetzen → Audit mit Vorher/Nachher und Begründung.
  - Regeln A §1.2: Gateway im Netz, nicht Netz-/Broadcastadresse, nicht im DHCP-Bereich, höchstens
    ein `primary`, `fhrp_member` braucht VIP mit gleicher Gruppe; DHCP-Bereiche im Netz, ohne
    Überlappung, ohne Gateway; VLAN gehört zum Standort.
  - Gateway-Liste geändert ⇒ zusätzlich Recht `network.gateways`, `requireRecentAuth(actor, 15)`
    und Audit-Aktion `network.gateways.update`.
  - Entfernte Gateways: `reserve` (Standard, Vermerk „ehem. Gateway“) oder `release`.
  - Belegte Zieladresse ⇒ 409 `gateway_conflict` mit Konfliktliste; Übernahme nur mit
    `confirmTakeover`, nie bei Kundenzuweisung.
  - `previewEdit` schreibt nichts und liefert Differenz, Konflikte, `requiresReauth`.
  - Kundensicht `get`: geteiltes Netz ⇒ `shared: true`, keine `device`/`note`/`dhcpNote`.
  - **Gateway-Schutztest:** Nur `createNetwork`/`editNetwork` können Gateway-Zeilen schreiben;
    die Sitzungsvariable ist nach jedem Lauf (auch nach Fehlern) zurückgesetzt.
  - Matrix: Zeilen 6, 7, 8 je Rolle.

### AP-09 – Adress-Service

- **Besitzt:** `src/server/services/address.ts`, `src/server/repo/address-repo.ts`,
  `src/app/api/v1/networks/[id]/addresses/**`, `src/app/api/v1/addresses/route.ts`,
  `src/app/api/v1/addresses/[id]/route.ts`, `src/app/api/v1/addresses/bulk/route.ts`,
  `tests/integration/address/**`.
- **Implementiert:** `addressService` vollständig (A §3.2).
- **Abhängig von:** AP-01 (`nextFreeAddresses`, `freeRanges`, `usableRange`), AP-02, AP-03.
- **Mocks:** keine (Netze für Tests über `createNetwork()` der Factories).
- **Akzeptanz:**
  - Eingaben werden im Service mit `addressSchemasFor(actor.type)` erneut strikt geprüft.
  - **Gateway-Schutz Ebene 3:** `update`, `release`, `bulk`, `allocate`, `create` lehnen
    Gateway-Zeilen bzw. -Adressen mit 409 `gateway_protected` ab – für jede Rolle, auch
    Superadmin (Test je schreibender Funktion × Rolle).
  - Kunden: nur eigene Netze bzw. eigene Einzel-IPs; nur `hostname`, `description`, `mac`,
    `status`; nicht bei `staff_locked` (`staff_locked`), nicht in DHCP-Bereichen
    (`address_in_dhcp_range`); in geteilten Netzen keine fremden Adressen sichtbar.
  - Zeile 10: Kunde ändert Hostname/Beschreibung einer einzeln zugewiesenen IP.
  - `create`/`allocate` unter Netzsperre (`lockPrefix`), Netz-/Broadcastadresse abgelehnt
    (`address_reserved`), Duplikat ⇒ `address_in_use`.
  - `nextFree` überspringt Gateways und DHCP-Bereiche; 50 parallele `allocate` ⇒ keine Duplikate.
  - `networkView` fasst freie Abschnitte zusammen und liefert DHCP-Bänder.
  - `release` löscht hart, Vorher-Zustand im Audit; bei Kundenzuweisung Eintrag in
    `assignment_history` beenden.
  - Matrix: Zeilen 9–13 und E1 je Rolle; Mandantentest.

### AP-10 – Zuweisungen

- **Besitzt:** `src/server/services/assignment.ts`, `src/server/repo/assignment-repo.ts`,
  `src/app/api/v1/prefixes/[id]/assignment/route.ts`,
  `src/app/api/v1/addresses/[id]/assignment/route.ts`,
  `src/app/api/v1/customers/[id]/assignments/route.ts`,
  `src/app/api/v1/assignments/history/route.ts`, `tests/integration/assignment/**`.
- **Implementiert:** `assignmentService` vollständig (A §1.3).
- **Abhängig von:** AP-02, AP-03; liest Prefixe/Adressen über `src/server/repo/base.ts`.
- **Mocks:** keine.
- **Akzeptanz:**
  - `assignPrefix`: unter `lockAddressSpace`, setzt `customer_id` und per Bereichs-Update
    `effective_customer_id` des Teilbaums; verschachtelte Zuweisung an anderen Kunden ⇒ 409
    `nested_assignment`; `assignment_history` in derselben Transaktion.
  - `assignAddress`: nur in Netzen ohne (anderen) Kunden; nie für Gateways.
  - `history`: „Wem gehörte Adresse X am Datum Y?“ – auch nach Löschung des Objekts.
  - **Mandantentest** als wiederverwendbare Hilfe: Nach Zuweisen/Entziehen sieht der Kunde das
    Netz sofort bzw. nicht mehr (Sichtbarkeitsfilter aus AP-00/AP-02).
  - Matrix: Zeilen 16, 17 (Operator darf zuweisen) je Rolle.

### AP-11 – UI Prefixe

- **Besitzt:** `src/app/(staff)/prefixes/**`, `src/app/(staff)/trash/**`,
  `src/components/ipam/prefix/**`, `prefixes.json`.
- **Implementiert:** Baum mit Filter Standort/Familie und nachgeladenen Kindern; Container-Seite
  (Kinder, freie Blöcke, Auslastung); Dialoge „Container anlegen“, „Nächstes freies Netz“,
  „Aufteilen“ (mit `dryRun`-Vorschau); Papierkorb mit Wiederherstellen.
- **Abhängig von:** AP-05; `prefixService` (AP-07), `siteService` (AP-04).
- **Mocks:** `withMockFallback` + `mockPrefixes`.
- **Akzeptanz:** Aktionen erscheinen nur mit Recht (`prefix.write`, `prefix.allocate`); „Netz
  anlegen“ verlinkt auf `/networks/new` (AP-12) – keine eigene Netz-Bearbeitung; IPv6-Auslastung
  ohne Prozentwert; Komponententests für Baum und Dialoge.

### AP-12 – UI Netz

- **Besitzt:** `src/app/(staff)/networks/**`, `src/components/ipam/network/**`,
  `src/components/ipam/address/**`, `networks.json`, `addresses.json`.
- **Implementiert:** `/networks/[id]` „Adressen pflegen“ (`NetworkSettingsCard` nur lesbar,
  `AddressTable` mit freien Abschnitten, DHCP-Bändern, Inline-Bearbeitung, Mehrfachauswahl,
  „Nächste freie IP“, Rasteransicht für IPv4 bis /22); `/networks/[id]/edit` und `/networks/new`
  „Netz bearbeiten“ (Abschnitte Basis, Gateways, DNS, DHCP; Prüfseite mit Differenz,
  Konfliktliste, Pflichtbegründung).
- **Abhängig von:** AP-05; `networkService` (AP-08), `addressService` (AP-09),
  `assignmentService` (AP-10), `HistoryList` (AP-03).
- **Mocks:** `withMockFallback` + `mockNetwork`, `mockAddressView`.
- **Akzeptanz:**
  - `AddressTable` und `NetworkSettingsCard` sind reine Komponenten mit Props
    `(daten, capabilities, callbacks)` – AP-14 verwendet sie unverändert im Portal.
  - Gateway-Zeilen zeigen ein Schloss und haben keine Zeilenaktionen.
  - `editNetworkAction` liegt unter `networks/[id]/edit/actions.ts` und wird nur dort und von
    `networks/new` importiert (Regel `edit-network-action-is-private`).
  - `reauth_required` öffnet den Step-up-Dialog und wiederholt die Aktion.
  - Komponententests: Tabelle (frei/DHCP/Gateway), Gateway-Editor, Differenzansicht.

### AP-13 – UI Stammdaten

- **Besitzt:** `src/app/(staff)/sites/**` (ohne `sites/[id]/vpn/**`), `src/app/(staff)/vlans/**`,
  `src/app/(staff)/customers/**`, `src/components/ipam/{site,vlan,customer,assignment}/**`,
  `sites.json`, `vlans.json`, `customers.json`, `assignments.json`.
- **Implementiert:** Listen und Detailseiten; Standort mit Reitern Übersicht · Netze · VLANs ·
  VPN (Link auf `sites/[id]/vpn`); Kunde mit Reitern Netze · Einzel-IPs · Benutzer · Historie;
  Zuweisungsdialoge (`AssignCustomerDialog`) – auch von AP-11/AP-12 einbindbar.
- **Abhängig von:** AP-05; AP-04, AP-10, AP-03 (`HistoryList`), AP-06 (Reiter Benutzer: Link).
- **Mocks:** `withMockFallback` + `mockSites`, `mockCustomers`.
- **Akzeptanz:** Interne Notiz und 2FA-Erzwingung nur für Betreiber; Löschen mit Bestätigung und
  verständlicher Meldung bei Abhängigkeiten; keine VRF-Seiten.

### AP-14 – Kundenportal

- **Besitzt:** `src/app/(portal)/portal/**` (ohne `layout.tsx` und `users/**`),
  `src/components/layout/slots/customer-switcher.tsx`, `portal.json`.
- **Implementiert:** Übersicht (meine Netze, meine Einzel-IPs, Auslastung), Netzliste, Netzseite
  (Adressen pflegen, Einstellungen nur lesbar), Einzel-IPs, Verlauf, Export; Kundenumschalter.
- **Abhängig von:** AP-05, Komponenten aus AP-12; `networkService`, `addressService`,
  `statsService`, `auditService`, `exportService`.
- **Mocks:** `withMockFallback` + `mockNetworkForCustomer`. Bis AP-12 gemergt ist: Seitenrahmen
  und Datenlader bauen, Komponenten danach einsetzen.
- **Akzeptanz:**
  - Keine Importe aus `(staff)` (Regel `portal-no-staff-code`); keine Verwaltungsseiten.
  - Kein Bearbeiten-Knopf an Netzeinstellungen; in geteilten Netzen nur eigene Adressen.
  - Bearbeitbar nur die Felder aus `capabilities.editableAddressFields`.
  - Seiten verwenden ausschließlich Kunden-DTOs (Typ `CustomerActor`).

### AP-15 – Suche und Statistik

- **Besitzt:** `src/server/services/{search,stats}.ts`, `src/server/repo/{search,stats}-repo.ts`,
  `src/app/api/v1/search/**`, `src/app/api/v1/stats/**`, `src/app/(staff)/page.tsx`,
  `src/app/(staff)/search/**`, `src/components/ipam/{usage,search}/**`,
  `src/components/layout/slots/global-search.tsx`, `dashboard.json`, `search.json`.
- **Implementiert:** `searchService`, `statsService`; Dashboard; `UsageBar`; globales Suchfeld.
- **Abhängig von:** AP-01 (`classifySearchInput`, `containingPrefixes`), AP-02; Daten über eigene
  Repos mit den Sichtbarkeitsfiltern.
- **Mocks:** Dashboard mit `withMockFallback`, solange AP-03 (`recent`) fehlt.
- **Akzeptanz:** Alle Treffer und Kennzahlen laufen durch den Sichtbarkeitsfilter (Mandantentest:
  Kunde B findet nichts von Kunde A – auch nicht über Hostname, MAC, Kundennummer); IP ⇒
  Adresszeile + enthaltende Prefixe per Punktabfrage; `LIKE 'x%'` auf Indizes, `%x%` mit Limit;
  IPv6-Netze ohne Prozentwert; Dashboard-Cache mit Scope im Schlüssel.

### AP-16 – Import/Export

- **Besitzt:** `src/server/csv/**`, `src/server/services/{export,import}.ts`,
  `src/server/repo/{export,import}-repo.ts`, `src/app/api/v1/export/**`,
  `src/app/api/v1/import/**`, `src/app/(staff)/{import,export}/**`,
  `src/server/scheduler/jobs/import-expiry.ts`, `importExport.json`, `tests/integration/csv/**`.
- **Implementiert:** `exportService`, `importService` (A §3.6).
- **Abhängig von:** AP-02, AP-03; Import schreibt über `addressService` (AP-09),
  `prefixService` (AP-07), `networkService` (AP-08).
- **Mocks:** Services in Tests per `vi.spyOn`, bis sie gemergt sind; Export liest über eigene
  Repo-Abfragen mit Sichtbarkeitsfilter.
- **Akzeptanz:** Export gestreamt, UTF-8 mit BOM, Trennzeichen wählbar, CSV-Injection entschärft
  (`=`, `+`, `-`, `@`), nur sichtbare Daten, Kunden-Spalten für Kundenakteure; Import zweistufig
  (Probelauf mit Bericht je Zeile → Übernehmen in einer Transaktion bzw. `skipInvalid`), Grenzen
  5 MB/10 000 Zeilen (`payload_too_large`); Gateways und `staff_locked` bleiben geschützt;
  Prefiximport mit Gateway-Spalten verlangt Rechte und Begründung wie „Netz bearbeiten“;
  Matrix: Zeilen 24–26.

### AP-17 – Abnahme (Welle 3)

Playwright-Abläufe je Rolle, Sicherheits-Suite (Mandantentrennung, Gateway-Schutz, Missbrauch von
Server Actions, Updater-Whitelist), Demodaten (`scripts/seed.mjs --demo`), OpenAPI-Zusammenführung
(`/api/v1/openapi.json`), Entfernen der Dev-Attrappe und aller `withMockFallback`-Aufrufe.
Besitzt: `tests/e2e/**`, `tests/security/**`.

---

## 3. Pakete Plan B

### AP-B1 – Auth-Kern

- **Besitzt:** `src/server/auth/{context,csrf,session-service,login-service,password-service,rate-limiter}.ts`,
  `src/server/repo/auth/{session,credential,rate-limit}-repo.ts`, `src/server/http/guards.ts`,
  `src/server/scheduler/runner.ts`, `src/instrumentation.ts`,
  `src/server/scheduler/jobs/{session-cleanup,rate-limit-cleanup}.ts`, `src/proxy.ts`,
  `src/app/(auth)/layout.tsx`, `src/app/(auth)/login/**`, `src/app/api/auth/logout/route.ts`,
  `src/components/layout/slots/{user-menu,maintenance-banner}.tsx`, `auth.json`,
  `tests/integration/auth/**`.
- **Implementiert:** `getAuthContext()` (Session-Cookie oder Bearer-Token über
  `apiTokenService.authenticate()`), `sessionService`, `loginService`, `passwordService`,
  `rateLimiter`, `assertWritable()`, `enforceRateLimit()`, Scheduler-Läufer, Login-Seite,
  `/login/2fa`, `proxy.ts` (Security-Header, CSP-Nonce, Weiterleitung ohne Cookie).
- **Abhängig von:** AP-00; `totpService.verify()`/`isRequiredFor()` (AP-B3),
  `entraService.isEnabled()` (AP-B2).
- **Mocks:** `totpService`, `entraService`, `apiTokenService` per `vi.spyOn`. Die Dev-Attrappe
  bleibt bis Welle 3 erhalten: echte Session hat Vorrang, `IPAM_DEV_AUTH=1` dient als Rückfall.
- **Akzeptanz:**
  - Cookie `__Host-ipam_session` (HttpOnly, Secure, SameSite=Lax), 32 Byte Zufall, in der DB nur
    SHA-256; Laufzeiten idle 8 h, absolut 7 Tage (lokal) bzw. 12 h (Entra); Rotation bei Login,
    2FA-Abschluss, Passwortwechsel.
  - Lokaler Login ist immer möglich; die Login-Seite zeigt „Mit Microsoft anmelden“ nur bei
    aktivem Entra.
  - 2FA nur, wenn eingerichtet oder erzwungen; `mfa_pending`-Sessions gelten als nicht
    angemeldet; 5 Fehlversuche verwerfen den Login-Vorgang.
  - Einheitliche Meldung „Anmeldung fehlgeschlagen“, Dummy-Verify bei unbekanntem Konto,
    Rehash bei veralteten Parametern.
  - Rate-Limits aus `RATE_LIMITS` atomar in `rate_limit_buckets`; keine Dauersperre.
  - Deaktivierter Benutzer, gesperrter Kunde oder gelöschtes Konto ⇒ Session ungültig.
  - Wartungsmodus: schreibende Requests ⇒ 503 `maintenance`, Lesen bleibt möglich.
  - CSRF: Origin-Prüfung für Route Handler; `returnTo` nur relativ.
  - Audit: `auth.login.success|failure`, `auth.logout`, `auth.session.revoked`, `auth.account.locked`.

### AP-B2 – Entra/SSO (optional)

- **Besitzt:** `src/server/auth/entra-service.ts`, `src/server/auth/entra/**`,
  `src/server/repo/auth/{identity,auth-provider,entra-mapping}-repo.ts`,
  `src/app/api/auth/entra/**`, `src/app/(staff)/admin/auth/**`, `src/app/(auth)/no-access/**`,
  `adminAuth.json`, `tests/integration/entra/**`.
- **Implementiert:** `entraService` vollständig (B §1.2, §1.4).
- **Abhängig von:** `sessionService.create()` (AP-B1), `secretBox` (AP-B3, selber Agent – zuerst
  umsetzen), `isValidRoleScope()`.
- **Mocks:** `sessionService` per `vi.spyOn`; OIDC gegen den Mock aus `compose.dev.yml`
  (`ENTRA_ISSUER_OVERRIDE=http://localhost:8090/entra`).
- **Akzeptanz:**
  - Ohne Konfiguration bzw. deaktiviert: kein Entra-Login, lokaler Login unverändert; Abschalten
    jederzeit möglich.
  - Nur der eigene Tenant: `iss` fest, `tid` muss dem konfigurierten Tenant entsprechen.
  - Identität = `(tid, oid)`; nie Auto-Link per E-Mail (`account_exists`), nur vorgemerkt oder
    aus eingeloggter Session.
  - state/nonce/PKCE im kurzlebigen Cookie `__Host-ipam_oidc`; Signatur, `aud`, `exp` geprüft.
  - Rollen-Sync je Login: `role_assignments` mit `source = 'entra_app_role' | 'entra_group'`
    neu setzen; Kundenkonten erben nie Betreiberrollen; ohne Mapping und ohne JIT-Standardrolle
    ⇒ `no_access` + Audit `auth.entra.denied`.
  - Step-up: `prompt=login&max_age=0`, Prüfung von `auth_time`.
  - Client-Secret nur verschlüsselt; Ablaufdatum mit Warnhinweis 30 Tage vorher.
  - Mindestens ein lokaler Superadmin bleibt erhalten (kein „Entra-only“ für alle).

### AP-B3 – Konto-Lifecycle

- **Besitzt:** `src/server/auth/{account-service,totp-service,api-token-service,secret-box}.ts`,
  `src/server/mail/**`, `src/server/repo/auth/{user-token,totp,api-token}-repo.ts`,
  `src/app/(auth)/{forgot-password,reset-password,invite}/**`,
  `src/app/(account)/account/security/**`, `src/components/layout/slots/reauth-dialog.tsx`,
  `scripts/create-admin.mjs`, `account.json`, `tests/integration/account/**`.
- **Implementiert:** `secretBox`, `mailer`, `accountService`, `totpService`, `apiTokenService`,
  Step-up-Dialog, `create-admin.mjs`.
- **Abhängig von:** `sessionService`, `passwordService`, `loginService.reauthenticate()` (AP-B1);
  `systemStateService` (`auth_policy`).
- **Mocks:** B1-Dienste per `vi.spyOn`; Mail gegen Mailpit (API auf Port 8025).
- **Akzeptanz:**
  - SMTP mit `SMTP_SECURITY = none | starttls | tls`; ohne `SMTP_HOST` wird der Link dem
    Einladenden einmalig angezeigt.
  - Einladung 7 Tage, Reset 30 min, jeweils einmalig, nur Hash gespeichert; Reset antwortet
    immer gleich, beendet alle Sessions und offenen Tokens, ersetzt 2FA nicht.
  - **2FA ist optional.** Erzwungen nur über `customers.require_2fa` bzw.
    `auth_policy.requireStaff2fa`; dann Einrichtung beim nächsten Login und kein Deaktivieren.
  - TOTP-Secret AES-256-GCM-verschlüsselt, Replay-Schutz über `last_used_step`, 10 Recovery-Codes
    (gehasht, einmalig).
  - API-Tokens `ipam_pat_<tokenId>_<secret>`: Klartext einmalig, Ablauf ≤ 365 Tage, Anlage mit
    Re-Auth ≤ 5 min, wirksame Rechte = Schnittmenge, deaktivierter Benutzer ⇒ Token tot.
  - `create-admin.mjs`: erster Superadmin ist ein **lokales** Konto (Einmal-Link oder
    Passwortdatei), idempotent, Vertrag in `docs/contracts/ipamctl.md` §8.
  - Audit: `auth.password.*`, `auth.2fa.*`, `auth.token.*`, `user.invited`.

### AP-B4 – VPN (nur Dokumentation)

- **Besitzt:** `src/server/services/vpn.ts`, `src/server/repo/vpn-repo.ts`,
  `src/app/api/v1/vpn/**`, `src/app/(staff)/vpn/**`, `src/app/(staff)/sites/[id]/vpn/**`,
  `src/components/ipam/vpn/**`, `vpn.json`, `tests/integration/vpn/**`.
- **Implementiert:** `vpnService` vollständig (B §2.2–2.4).
- **Abhängig von:** AP-01 (`overlaps`), AP-02, AP-03; `prefixService.allocate()` und
  `createContainer()` (AP-07) für Pools und Transfernetze.
- **Mocks:** `prefixService` per `vi.spyOn`, bis AP-07 gemergt ist; Seiten mit `withMockFallback`.
- **Akzeptanz:**
  - Transfernetz = Prefix `kind = 'network'`, `role = 'transfer'`, ohne Standort, vergeben über
    `prefixService.allocate()`; `tunnelIp` Seite a/b = erste/zweite Adresse; Pool erschöpft ⇒
    `prefix_exhausted`; manuelles Transfernetz mit Überschneidungsprüfung.
  - Überschneidung direkt (Standort A gegen B, inkl. Custom-Routen) und transitiv
    (Zusammenhangskomponenten über Tunnel mit `transit = true`); blockiert mit 409 `vpn_overlap`,
    überschreibbar mit Begründung (`nat = true`, Audit `vpn.overlap.overridden`).
  - Keine privaten Schlüssel, keine Konfig-Erzeugung; nur Public Key und Freitext zum
    Aufbewahrungsort.
  - Rechte: `vpn.read` (SA, NA, OP, RO), `vpn.write` (SA, NA); Kunden ⇒ 403 und kein
    Navigationseintrag.
  - `checkPrefixConflicts()` ist implementiert; die Verdrahtung in den Prefix-Service folgt in
    Welle 3.

### AP-B5 – Stack und Images

- **Besitzt:** `deploy/**` (`compose.dev.yml` und `deploy/dev/**` nur erweitern),
  `deploy/docker/{app,updater}.Dockerfile`, `.dockerignore`, `src/app/api/health/**`,
  `scripts/healthcheck.mjs`, `docs/betrieb/**`.
- **Implementiert:** `deploy/stack.yml` (Dienste `proxy`, `app`, `mariadb`, `updater`, `backup`;
  Netze `edge_net`, `db_net`, `updater_net`; Secrets; Rolling Update), Caddy-Konfiguration
  (`TLS_MODE`, blockt `/api/health/*` von außen), MariaDB-Konfiguration und Init-SQL für die
  Benutzer `ipam_app`/`ipam_migrate` (Rechte: `docs/contracts/datenbank.md`), Health-Endpunkte.
- **Abhängig von:** AP-00 (`healthReadySchema`, `systemStateService`, `scripts/migrate.mjs`);
  Updater-Image-Inhalt von AP-B6.
- **Mocks:** Updater-Image zunächst mit dem Skelett aus `updater/`.
- **Akzeptanz:**
  - App-Image: `output: standalone`, non-root, read-only-fähig, enthält `drizzle/` und
    `scripts/`; `node scripts/migrate.mjs --status` läuft im Image.
  - Images heißen `ghcr.io/getzorma/ipam-app` und `ghcr.io/getzorma/ipam-updater`.
  - `/api/health/live` ohne DB; `/api/health/ready` nach `healthReadySchema`, 503 bei
    inkompatiblem Schema; beide über `publicApi({ csrf: false })`.
  - App ohne Docker-Socket; Updater nur über `updater_net` erreichbar.
  - `ipam_app` hat auf `audit_log` nur `SELECT, INSERT`.
  - `hadolint` sauber; lokaler Test: `docker stack deploy` auf Single-Node-Swarm mit `TLS_MODE=internal`.

### AP-B6 – `ipamctl` und Updater-Service

- **Besitzt:** `updater/**`.
- **Implementiert:** alle Befehle aus `docs/contracts/ipamctl.md`; HTTP-API nach
  `packages/updater-contract/src/api.ts`.
- **Abhängig von:** Vertragspaket (eingefroren); `deploy/stack.yml` und Images von AP-B5;
  `scripts/migrate.mjs`.
- **Mocks:** Docker über eine Schnittstelle `DockerClient` mit Attrappe in Tests; MariaDB über
  Testcontainers; Stack-Datei als Fixture, bis AP-B5 gemergt ist.
- **Akzeptanz:**
  - Manifest: Ed25519-Signatur über die exakten Bytes, Schema, Registry-Allowlist,
    `checkUpgrade()`; Tests für falsche Signatur, ältere Version, fremde Registry,
    übersprungene Zwischenversion.
  - HMAC: `verifyRequest()` + Nonce-Cache; Replay und Zeitversatz abgelehnt; keine Aktion
    außerhalb der Whitelist; ein Job zur Zeit (`busy`).
  - Update-Ablauf B §3.4 mit Journal nach `journalEventSchema`; jeder Schritt idempotent;
    Fehlerpfade: Migration ⇒ Restore, Deploy/Verify ⇒ Rollback; Exit-Codes nach `IPAMCTL_EXIT`.
  - Wartungsmodus per SQL nach `maintenanceStateSchema`.
  - Prozesse nur mit Argument-Arrays; keine Secrets im Journal.
  - Backup: Dump + zstd + Prüfsumme + `backupMetaSchema`, Aufbewahrung, optional `age`.
  - Abhängigkeiten nur aus `updater/package.json` (eigenes Paket – Änderungen dort sind erlaubt).

### AP-B7 – `setup.sh`

- **Besitzt:** `setup.sh`, `tests/setup-sh/**` (bats), `docs/installation.md`.
- **Implementiert:** Befehle `install`, `update`, `status`, `backup`, `restore`, `rollback`,
  `config`, `reset-admin`, `export-keys`, `uninstall` (B §3.6) als dünner Auslöser für `ipamctl`.
- **Abhängig von:** AP-B5 (Stack, Images), AP-B6 (CLI), AP-B3 (`create-admin.mjs`).
- **Mocks:** `docker` und `ipamctl` als Stub-Skripte im `PATH` der bats-Tests.
- **Akzeptanz:** idempotent; `--non-interactive` mit `--config` bzw. `IPAM_*`-Variablen, Secrets
  über `*_FILE`; Entra-Abfrage **überspringbar**; erster Admin als lokales Konto (Einmal-Link im
  Terminal oder `IPAM_ADMIN_PASSWORD_FILE`); SMTP-Abfrage mit `SMTP_SECURITY`; Exit-Codes von
  `ipamctl` durchgereicht; Signaturprüfung des Manifests vor dem Start; `shellcheck`-sauber.

### AP-B8 – Web-Updater-UI

- **Besitzt:** `src/server/updater-client/**`, `src/server/services/{update,system-settings}.ts`,
  `src/app/api/admin/system/**`, `src/app/(staff)/admin/system/**`,
  `src/app/(staff)/admin/settings/**`, `src/components/layout/slots/update-banner.tsx`,
  `src/server/scheduler/jobs/update-check.ts`, `system.json`, `tests/integration/updater-ui/**`.
- **Implementiert:** `updaterClient` (HMAC über `signRequest()`), `updateService`,
  `systemSettingsService`, Seiten Updates/Backups und Einstellungen, SSE-Fortschritt, Banner.
- **Abhängig von:** Vertragspaket; `requireRecentAuth` und Step-up-Dialog (AP-B3);
  `systemStateService`; `mailer.verify()` (AP-B3).
- **Mocks:** Updater-Attrappe als lokaler HTTP-Server in Tests (implementiert `UpdaterApi`);
  Seiten mit `withMockFallback`.
- **Akzeptanz:** nur Recht `system.update` (Superadmin), nie per API-Token; Start mit Re-Auth
  ≤ 5 min und Eintippen der Zielversion; Kennzeichen Sicherheitsupdate / nicht ohne Restore
  rückrollbar / Zwischenversion nötig; Changelog sanitisiert (`rehype-sanitize`); SSE mit
  `Last-Event-ID`-Wiederaufnahme; Manifest-URLs nur vom festen Host; Update-Check höchstens
  1×/min und abschaltbar; Einstellungen: 2FA-Richtlinie für Betreiber (Standard aus), SMTP-Test.

### AP-B9 – CI, Release, Security-Tests

- **Besitzt:** `.github/workflows/**` (übernimmt `ci.yml`), `scripts/ci/**`, `tests/security/**`.
- **Implementiert:** Migrations-Lint (Expand/Contract), Playwright-Job, shellcheck/bats, hadolint,
  Abhängigkeits-Audit, Secret-Scan; Release-Workflow (Multi-Arch-Build, Push nach GHCR, SBOM,
  `release.json` nach `releaseManifestSchema` mit Digests, Ed25519-Signatur, Kanal-Index);
  Promotion beta → stable; Upgrade-Test N-1 → N.
- **Abhängig von:** allen Paketen; startet zuletzt.
- **Akzeptanz:** PR-Pipeline grün auf `main`; erzeugtes Manifest besteht
  `ipamctl verify-manifest`; Signaturschlüssel nur im geschützten Environment.

---

## 4. Kopplungen und wie sie entschärft sind

| Kopplung                                                    | Lösung                                                               |
| ----------------------------------------------------------- | -------------------------------------------------------------------- |
| AP-08 schreibt Gateway-Adresszeilen, AP-09 besitzt Adressen | eingefrorene Funktionen in `gateway-address-repo.ts` (AP-00)         |
| AP-10, AP-15, AP-16, B4 lesen Prefixe/Adressen              | `src/server/repo/base.ts` + Sichtbarkeitsfilter (AP-00)              |
| AP-07 ↔ AP-08 (`allocate` ↔ `createNetwork`)                | selber Agent, Reihenfolge 07 → 08                                    |
| B4 braucht `prefixService.allocate()`                       | Vertrag + `vi.spyOn` bis zum Merge                                   |
| Alle Services brauchen `can`, `Visibility`, `audit.record`  | funktionsfähige Grundfassungen (AP-00)                               |
| B1, B3, B5, B8 brauchen `system_state`                      | `systemStateService` (AP-00)                                         |
| UI braucht Services                                         | `withMockFallback` + gemeinsame Fixtures                             |
| Mehrere Pakete brauchen Layout-Plätze bzw. Scheduler-Jobs   | je Paket eine eigene Datei (Slots, Jobs)                             |
| Portal verwendet Komponenten aus AP-12                      | reine Komponenten mit `capabilities`; AP-14 beginnt mit Seitenrahmen |

## 5. Offene Punkte für den Koordinator

1. **VPN-Rechte:** A §2.2 Zeile 27 nennt für „Systemeinstellungen, Updater, VPN“ nur Superadmin;
   B §2.1 sieht Schreibrechte für Netzadmin und Lesen für Operator vor. Umgesetzt ist B
   (`vpn.read`: SA/NA/OP/RO, `vpn.write`: SA/NA) als Ergänzungszeilen E3/E4 der Matrix. Soll
   strikt A gelten, genügt eine Änderung in `src/server/authz/permissions.ts`.
2. **VPN-Pfad:** Die Seiten liegen unter `/vpn` statt `/admin/vpn`, weil nicht nur Admins sie
   nutzen.
3. **Standort-Scope und standortlose Objekte:** Nach A §2.1 sind Objekte ohne Standort nur mit
   globalem Scope änderbar. Das betrifft auch Kunden: Ein Operator mit Standort-Scope kann Kunden
   lesen, aber nicht anlegen. Falls anders gewünscht: Regel in `can()` für `customer.write`.
4. **Adress-Eindeutigkeit:** Der Gesamtplan nennt `UNIQUE (address, live)`; Adressen haben aber
   kein Soft-Delete (Freigeben löscht hart, A §1.2). Umgesetzt ist `UNIQUE (family, address)`.
5. **Audit-Löschlauf:** Der App-Benutzer darf in `audit_log` nicht löschen. Der Löschlauf braucht
   daher den Migrationsbenutzer (z. B. als Schritt des Backup-Dienstes) – zwischen AP-03, AP-B5
   und AP-B6 festzulegen.
6. **Images von Caddy und MariaDB:** Die Registry-Allowlist erlaubt neben `ghcr.io/getzorma/ipam-*`
   die offiziellen Images `docker.io/library/{caddy,mariadb}`. Sollen auch sie nach GHCR
   gespiegelt werden, ist `IMAGE_ALLOWLIST` anzupassen.
7. **IP-Bibliothek:** `src/lib/ip/core.ts` ist bereits implementiert (Factories und Schema-Tests
   brauchen sie); AP-01 übernimmt und härtet sie.
8. **`AUTH_2FA_POLICY`, `AUTH_LOCAL_ENABLED`, `AUTH_STAFF_ENTRA_ONLY`** aus B §3.10 entfallen
   (2FA optional, lokale Konten immer verfügbar); die 2FA-Erzwingung liegt in der Datenbank.

### 5.1 Entscheidungen des Koordinators (2026-12-19)

1. **VPN-Rechte:** Es bleibt bei Plan B (`vpn.read`: SA/NA/OP/RO, `vpn.write`: SA/NA). Pfad `/vpn`.
2. **Standort-Scope:** Wie umgesetzt – standortlose Objekte (auch Kunden) nur mit globalem Scope änderbar.
3. **Adress-Eindeutigkeit:** `UNIQUE (family, address)` ist korrekt.
4. **Audit-Löschlauf:** gehört **AP-B6**: `ipamctl audit-purge` (vom `backup`-Dienst nach Zeitplan aufgerufen) mit dem
   Migrationsbenutzer und `@ipam_audit_purge`; Aufbewahrung `AUDIT_RETENTION_DAYS` (Standard 0 = unbegrenzt).
   AP-03 lässt `src/server/scheduler/jobs/audit-retention.ts` als dokumentierten No-op und liefert nur die
   Abfrage-/Anzeigeseite.
5. **Caddy/MariaDB-Images:** offizielle Images bleiben in der Allowlist, im Manifest per Digest gepinnt. Kein Spiegeln.

### 5.2 Ablauf für Parallel-Agenten

- Jeder Agent arbeitet in einem eigenen Worktree auf **einem** Branch `agent/<kürzel>` (z. B. `agent/fable-1`),
  mit einem oder mehreren Commits je Paket. Nicht pushen. Der Koordinator merged nach `main`.
- Dev-Server-/E2E-Port je Agent: siehe Auftrag. Integrationstests gegen die geteilte Dev-MariaDB
  (`TEST_DATABASE_URL=mysql://root:root@127.0.0.1:3307/`).
