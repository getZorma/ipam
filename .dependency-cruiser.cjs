/**
 * Architekturregeln für den Abhängigkeitsgraphen (Plan A §2.4, §4.2; Gesamtplan §4).
 * Läuft in `pnpm lint` und in CI. Regeln ändert nur der Koordinator.
 */
/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'ip-lib-is-pure',
      comment:
        'src/lib/ip ist reine Mathematik: keine Server-, Next-, React- oder Node-Abhängigkeiten (nur ipaddr.js).',
      severity: 'error',
      from: { path: '^src/lib/ip/', pathNot: '\\.test\\.ts$' },
      to: {
        pathNot: ['^src/lib/ip/', 'node_modules/ipaddr\\.js/'],
      },
    },
    {
      name: 'contracts-are-pure',
      comment:
        'Verträge und Rechte-Namen sind client-sicher: keine DB, keine Repos, keine Services, kein server-only.',
      severity: 'error',
      from: {
        path: [
          '^src/server/contracts/',
          '^src/server/authz/(roles|permissions|types|can)\\.ts$',
          '^src/server/errors\\.ts$',
        ],
      },
      to: {
        path: [
          '^src/server/(db|repo|services|auth|audit|http|config|mail|csv|updater-client)/',
          '^src/server/authz/(actor|visibility|index)\\.ts$',
          '^src/server/log\\.ts$',
          'server-only',
          '^src/app/',
          '^src/components/',
        ],
      },
    },
    {
      name: 'db-only-via-repo',
      comment:
        'Einzige Schicht mit DB-Zugriff ist server/repo. Services nutzen nur withTx/lockAddressSpace (db/tx), Fehlerabbildung und Binär-Helfer.',
      severity: 'error',
      from: { path: '^src/', pathNot: ['^src/server/repo/', '^src/server/db/'] },
      to: {
        path: '^src/server/db/',
        pathNot: '^src/server/db/(tx|errors|binary|network-edit-context)\\.ts$',
        // Nur als Typ (z. B. `Tx`, `DbOrTx`) ist der Client überall erlaubt.
        dependencyTypesNot: ['type-only'],
      },
    },
    {
      name: 'network-edit-context-is-restricted',
      comment:
        'Den Trigger-Kontext @ipam_network_edit öffnen nur Netz-Service (AP-08) und Prefix-Service (AP-07: Aufteilen/Löschen von Netzen).',
      severity: 'error',
      from: {
        path: '^src/',
        pathNot: [
          '^src/server/services/(network|prefix)(\\.ts$|/)',
          '^src/server/repo/(network|prefix)[^/]*(\\.ts$|/)',
          '^src/server/db/',
        ],
      },
      to: { path: '^src/server/db/network-edit-context\\.ts$' },
    },
    {
      name: 'gateway-address-repo-is-restricted',
      comment: 'Gateway-Adresszeilen schreibt nur der Netz-Service (AP-08).',
      severity: 'error',
      from: {
        path: '^src/',
        pathNot: [
          '^src/server/services/network(\\.ts$|/)',
          '^src/server/repo/network[^/]*(\\.ts$|/)',
        ],
      },
      to: { path: '^src/server/repo/gateway-address-repo\\.ts$' },
    },
    {
      name: 'ui-no-db-or-repo',
      comment:
        'Seiten, Route Handler, Server Actions und Komponenten greifen nie direkt auf DB oder Repos zu – nur über Services.',
      severity: 'error',
      from: { path: ['^src/app/', '^src/components/', '^src/navigation/', '^src/i18n/'] },
      to: { path: ['^src/server/db/', '^src/server/repo/'] },
    },
    {
      name: 'components-only-client-safe-server-code',
      comment:
        'Komponenten importieren aus src/server nur Verträge, Rollen-/Rechte-Namen und Fehlerklassen. Daten kommen als Props von den Seiten.',
      severity: 'error',
      from: {
        path: ['^src/components/', '^src/navigation/', '^src/hooks/', '^src/lib/'],
        // Layout-Slots sind Server Components und laden ihre Daten selbst über Services.
        pathNot: '^src/components/layout/slots/',
      },
      to: {
        path: '^src/server/',
        pathNot: [
          '^src/server/contracts/',
          '^src/server/authz/(roles|permissions|types|can)\\.ts$',
          '^src/server/errors\\.ts$',
        ],
      },
    },
    {
      name: 'portal-no-staff-code',
      comment:
        'Das Kundenportal enthält keine Verwaltungsseiten und importiert nichts aus der Betreiber-Oberfläche (insbesondere keine Admin-Actions).',
      severity: 'error',
      from: { path: '^src/app/\\(portal\\)/' },
      to: { path: ['^src/app/\\(staff\\)/', '^src/app/\\(account\\)/', '^src/app/\\(auth\\)/'] },
    },
    {
      name: 'staff-no-portal-code',
      severity: 'error',
      comment: 'Geteilte Komponenten liegen unter src/components, nicht in einer Route-Group.',
      from: { path: '^src/app/\\((staff|account|auth)\\)/' },
      to: { path: '^src/app/\\(portal\\)/' },
    },
    {
      name: 'edit-network-action-is-private',
      comment:
        '„Netz bearbeiten“ ist ein eigener Vorgang: Seine Server Action wird nur von den Seiten networks/[id]/edit und networks/new importiert – nie von der Adresspflege.',
      severity: 'error',
      from: {
        path: '^src/',
        pathNot: '^src/app/\\(staff\\)/networks/(\\[id\\]/edit|new)/',
      },
      to: { path: '^src/app/\\(staff\\)/networks/(\\[id\\]/edit|new)/' },
    },
    {
      name: 'pages-do-not-import-route-handlers',
      severity: 'error',
      comment: 'Route Handler sind Einstiegspunkte, keine Bibliothek.',
      from: { path: '^src/', pathNot: '^src/app/api/' },
      to: { path: '^src/app/api/' },
    },
    {
      name: 'app-is-a-leaf',
      severity: 'error',
      comment: 'src/server, src/lib und src/components importieren nichts aus src/app.',
      from: { path: ['^src/server/', '^src/lib/', '^src/components/', '^src/navigation/'] },
      to: { path: '^src/app/' },
    },
    {
      name: 'src-does-not-import-tests',
      severity: 'error',
      from: { path: '^(src|updater|packages)/', pathNot: '\\.test\\.tsx?$' },
      to: { path: '^tests/' },
    },
    {
      name: 'updater-is-independent',
      comment:
        'Der Updater teilt mit der App nur das Vertragspaket – nie Code aus src/. Die App importiert nichts aus updater/.',
      severity: 'error',
      from: { path: '^updater/' },
      to: { path: '^src/' },
    },
    {
      name: 'app-does-not-import-updater',
      severity: 'error',
      from: { path: '^src/' },
      to: { path: '^updater/' },
    },
    {
      name: 'contract-package-is-standalone',
      severity: 'error',
      from: { path: '^packages/updater-contract/' },
      to: { path: ['^src/', '^updater/'] },
    },
    {
      name: 'no-circular',
      severity: 'warn',
      comment: 'Zyklen vermeiden (reine Typ-Zyklen sind unkritisch und ausgenommen).',
      from: {},
      to: { circular: true, viaOnly: { dependencyTypesNot: ['type-only'] } },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: ['^src/components/ui/', '\\.d\\.ts$'] },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      mainFields: ['module', 'main', 'types', 'typings'],
    },
  },
};
