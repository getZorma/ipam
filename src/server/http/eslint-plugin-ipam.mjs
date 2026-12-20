// @ts-check
/**
 * ESLint-Regeln für die Einstiegspunkte (Plan A §2.4, Plan B §1.5) – Besitzer AP-02/AP-B1.
 *
 *   ipam/wrapped-entrypoints      Jede `route.ts` unter `src/app` und jede `'use server'`-Datei
 *                                 exportiert ausschließlich Wrapper-Ergebnisse:
 *                                 `withApi`/`publicApi` (Route Handler) bzw.
 *                                 `authedAction`/`publicAction` (Server Actions).
 *                                 Ausnahme: Route-Segment-Konfiguration (`dynamic`, `runtime` …)
 *                                 und reine Typ-Exporte.
 *   ipam/no-inline-server-actions Kein `'use server'` in Funktionsrümpfen – solche Actions
 *                                 liefen an den Wrappern vorbei.
 *
 * Einbinden in `eslint.config.mjs` (geteilte Datei, Änderung über den Koordinator):
 *
 *   import ipam from './src/server/http/eslint-plugin-ipam.mjs';
 *   …
 *   { files: ['src/**\/*.{ts,tsx}'], plugins: { ipam }, rules: ipam.configs.recommended.rules },
 *
 * Bis dahin setzt `src/server/http/entrypoints.test.ts` dieselben Regeln in `pnpm test` durch.
 */

/** Module, aus denen die Wrapper stammen müssen. */
const WRAPPER_MODULES = ['@/server/http', '@/server/http/wrappers', '@/server/http/stub'];

const ROUTE_WRAPPERS = new Set([
  'withApi',
  'publicApi',
  'notImplementedRoute',
  'notImplementedPublicRoute',
]);
const ACTION_WRAPPERS = new Set(['authedAction', 'publicAction']);

/** Route-Segment-Konfiguration von Next.js – keine Handler, daher erlaubt. */
const ROUTE_SEGMENT_CONFIG = new Set([
  'dynamic',
  'dynamicParams',
  'revalidate',
  'fetchCache',
  'runtime',
  'preferredRegion',
  'maxDuration',
]);

const HTTP_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);

const ROUTE_FILE = /(^|[\\/])src[\\/]app[\\/](?:.*[\\/])?route\.(?:ts|tsx|js|jsx|mjs)$/;

/**
 * Nur die Alias-Pfade zählen – ein gleichnamiger Export aus einem anderen Modul ist kein Wrapper.
 * @param {string} source
 */
function isWrapperModule(source) {
  return WRAPPER_MODULES.includes(source);
}

/** @param {any} program */
function hasUseServerDirective(program) {
  for (const statement of program.body) {
    if (
      statement.type === 'ExpressionStatement' &&
      statement.expression.type === 'Literal' &&
      typeof statement.expression.value === 'string'
    ) {
      if (statement.expression.value === 'use server') return true;
      continue; // weitere Direktiven (z. B. 'use strict')
    }
    return false;
  }
  return false;
}

/** @param {any} node */
function isTypeOnly(node) {
  if (node.exportKind === 'type') return true;
  const type = node.declaration?.type;
  return (
    type === 'TSTypeAliasDeclaration' ||
    type === 'TSInterfaceDeclaration' ||
    type === 'TSDeclareFunction'
  );
}

/**
 * Entfernt TypeScript-Hüllen um einen Ausdruck (`x as T`, `x satisfies T`, `x!`, `<T>x`).
 * @param {any} node
 */
function unwrap(node) {
  let current = node;
  while (
    current &&
    (current.type === 'TSAsExpression' ||
      current.type === 'TSSatisfiesExpression' ||
      current.type === 'TSNonNullExpression' ||
      current.type === 'TSTypeAssertion')
  ) {
    current = current.expression;
  }
  return current;
}

/** @type {import('eslint').Rule.RuleModule} */
const wrappedEntrypoints = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'route.ts und "use server"-Dateien exportieren nur Ergebnisse von withApi/publicApi bzw. authedAction/publicAction',
    },
    schema: [],
    messages: {
      notWrapped:
        '`{{name}}` muss das Ergebnis von {{wrappers}} sein (Import aus `@/server/http`). Einstiegspunkte ohne Wrapper umgehen Anmeldung, CSRF-Schutz und Rechteprüfung.',
      notConst: '`{{name}}` muss mit `const` deklariert werden.',
      nakedFunction:
        'Exportierte Funktion `{{name}}`: Einstiegspunkte werden nur als Wrapper-Ergebnis exportiert ({{wrappers}}).',
      noDefault: 'Kein `export default` in Einstiegspunkten – nur benannte Wrapper-Ergebnisse.',
      noReExport:
        'Keine Re-Exporte in Einstiegspunkten – jeder Export wird hier sichtbar als Wrapper-Ergebnis deklariert.',
      unknownRouteExport:
        '`{{name}}` ist weder HTTP-Methode noch Route-Segment-Konfiguration. Hilfsfunktionen gehören nicht in eine route.ts.',
      destructured:
        'Exporte in Einstiegspunkten werden einzeln und ohne Destrukturierung deklariert.',
    },
  },
  create(context) {
    const filename = context.filename;
    const program = context.sourceCode.ast;
    const isRoute = ROUTE_FILE.test(filename);
    const isAction = hasUseServerDirective(program);
    if (!isRoute && !isAction) return {};

    // Server Actions haben Vorrang: eine `'use server'`-Datei ist nie zugleich Route Handler.
    const allowed = isAction ? ACTION_WRAPPERS : ROUTE_WRAPPERS;
    const wrappers = [...allowed].map((name) => `${name}()`).join(' / ');

    /** Lokaler Name → importierter Wrapper. @type {Map<string, string>} */
    const wrapperLocals = new Map();

    /** @param {any} init */
    function isWrapperCall(init) {
      const expression = unwrap(init);
      if (!expression || expression.type !== 'CallExpression') return false;
      const callee = unwrap(expression.callee);
      return callee?.type === 'Identifier' && wrapperLocals.has(callee.name);
    }

    return {
      ImportDeclaration(node) {
        if (typeof node.source.value !== 'string' || !isWrapperModule(node.source.value)) return;
        for (const specifier of node.specifiers) {
          if (specifier.type !== 'ImportSpecifier') continue;
          const imported =
            specifier.imported.type === 'Identifier'
              ? specifier.imported.name
              : String(specifier.imported.value);
          if (allowed.has(imported)) wrapperLocals.set(specifier.local.name, imported);
        }
      },

      ExportDefaultDeclaration(node) {
        context.report({ node, messageId: 'noDefault' });
      },

      ExportAllDeclaration(node) {
        if (/** @type {any} */ (node).exportKind === 'type') return;
        context.report({ node, messageId: 'noReExport' });
      },

      ExportNamedDeclaration(node) {
        if (isTypeOnly(node)) return;
        const declaration = /** @type {any} */ (node.declaration);

        if (!declaration) {
          // `export { a, b }` bzw. `export { a } from '…'`
          const runtime = node.specifiers.filter(
            (specifier) => /** @type {any} */ (specifier).exportKind !== 'type',
          );
          if (runtime.length > 0) context.report({ node, messageId: 'noReExport' });
          return;
        }

        if (declaration.type === 'FunctionDeclaration' || declaration.type === 'ClassDeclaration') {
          context.report({
            node: declaration,
            messageId: 'nakedFunction',
            data: { name: declaration.id?.name ?? '(anonym)', wrappers },
          });
          return;
        }

        if (declaration.type !== 'VariableDeclaration') {
          // z. B. `export enum` – Laufzeitwert ohne Wrapper
          context.report({
            node: declaration,
            messageId: 'notWrapped',
            data: { name: declaration.id?.name ?? '(unbekannt)', wrappers },
          });
          return;
        }

        for (const declarator of declaration.declarations) {
          if (declarator.id.type !== 'Identifier') {
            context.report({ node: declarator, messageId: 'destructured' });
            continue;
          }
          const name = declarator.id.name;
          if (isRoute && !isAction && ROUTE_SEGMENT_CONFIG.has(name)) continue;
          if (isRoute && !isAction && !HTTP_METHODS.has(name)) {
            context.report({ node: declarator, messageId: 'unknownRouteExport', data: { name } });
            continue;
          }
          if (declaration.kind !== 'const') {
            context.report({ node: declarator, messageId: 'notConst', data: { name } });
            continue;
          }
          if (!isWrapperCall(declarator.init)) {
            context.report({
              node: declarator,
              messageId: 'notWrapped',
              data: { name, wrappers },
            });
          }
        }
      },
    };
  },
};

/** @type {import('eslint').Rule.RuleModule} */
const noInlineServerActions = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Kein "use server" in Funktionsrümpfen – Server Actions stehen in "use server"-Dateien und laufen über authedAction/publicAction',
    },
    schema: [],
    messages: {
      inline:
        'Inline-Server-Action: `"use server"` im Funktionsrumpf umgeht `authedAction()`. Die Action gehört in eine `actions.ts` mit `\'use server\'` am Dateianfang.',
    },
  },
  create(context) {
    /** @param {any} node */
    function check(node) {
      const body = node.body;
      if (!body || body.type !== 'BlockStatement') return;
      for (const statement of body.body) {
        if (
          statement.type === 'ExpressionStatement' &&
          statement.expression.type === 'Literal' &&
          typeof statement.expression.value === 'string'
        ) {
          if (statement.expression.value === 'use server') {
            context.report({ node: statement, messageId: 'inline' });
          }
          continue;
        }
        break;
      }
    }
    return {
      FunctionDeclaration: check,
      FunctionExpression: check,
      ArrowFunctionExpression: check,
    };
  },
};

/** @type {import('eslint').ESLint.Plugin} */
const plugin = {
  meta: { name: 'eslint-plugin-ipam', version: '1.0.0' },
  rules: {
    'wrapped-entrypoints': wrappedEntrypoints,
    'no-inline-server-actions': noInlineServerActions,
  },
  configs: {
    recommended: {
      rules: {
        'ipam/wrapped-entrypoints': 'error',
        'ipam/no-inline-server-actions': 'error',
      },
    },
  },
};

export default plugin;
