/** Tests der ESLint-Regeln für Einstiegspunkte (AP-02/AP-B1). */
import { RuleTester } from 'eslint';
import nextTs from 'eslint-config-next/typescript';
import { describe, it } from 'vitest';
import plugin from './eslint-plugin-ipam.mjs';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

// Derselbe TypeScript-Parser wie in eslint.config.mjs (kommt mit eslint-config-next).
const parser = nextTs.find((config) => config.languageOptions?.parser)?.languageOptions?.parser;
if (!parser) throw new Error('TypeScript-Parser aus eslint-config-next nicht gefunden');

const tester = new RuleTester({
  languageOptions: { parser, ecmaVersion: 'latest', sourceType: 'module' },
});

const ROUTE = '/repo/src/app/api/v1/sites/route.ts';
const NESTED_ROUTE = '/repo/src/app/api/v1/sites/[id]/restore/route.ts';
const ACTIONS = '/repo/src/app/(staff)/sites/actions.ts';
const PAGE = '/repo/src/app/(staff)/sites/page.tsx';

tester.run('wrapped-entrypoints', plugin.rules!['wrapped-entrypoints']!, {
  valid: [
    {
      name: 'Route Handler über withApi',
      filename: ROUTE,
      code: `
        import { withApi } from '@/server/http';
        export const dynamic = 'force-dynamic';
        export const maxDuration = 30;
        export const GET = withApi({ permission: 'site.read' }, async () => []);
        export const POST = withApi<unknown, unknown, { name: string }>({ permission: 'site.write' }, async () => ({}));
      `,
    },
    {
      name: 'Platzhalter und publicApi',
      filename: NESTED_ROUTE,
      code: `
        import { notImplementedRoute, notImplementedPublicRoute } from '@/server/http/stub';
        import { publicApi as open } from '@/server/http/wrappers';
        export const POST = notImplementedRoute('AP-04', 'site.write');
        export const GET = notImplementedPublicRoute('AP-B5');
        export const DELETE = open({ csrf: false }, async () => undefined);
      `,
    },
    {
      name: 'Server Actions über authedAction/publicAction, Typ-Exporte erlaubt',
      filename: ACTIONS,
      code: `
        'use server';
        import { authedAction, publicAction } from '@/server/http';
        import type { Foo } from './types';
        export type { Foo };
        export interface Input { name: string }
        export type Output = { id: number };
        export const createSiteAction = authedAction({ permission: 'site.write', input: schema }, async () => 1);
        export const loginAction = publicAction({ input: schema }, async () => 1) satisfies unknown;
      `,
    },
    {
      name: 'andere Dateien sind nicht betroffen',
      filename: PAGE,
      code: `
        export default function Page() { return null; }
        export const metadata = { title: 'x' };
        export function helper() {}
      `,
    },
    {
      name: 'eine Datei namens myroute.ts ist kein Route Handler',
      filename: '/repo/src/app/api/v1/sites/myroute.ts',
      code: `export function helper() {}`,
    },
  ],
  invalid: [
    {
      name: 'nackte async-Funktion als Handler',
      filename: ROUTE,
      code: `export async function GET() { return Response.json([]); }`,
      errors: [{ messageId: 'nakedFunction' }],
    },
    {
      name: 'Pfeilfunktion ohne Wrapper',
      filename: ROUTE,
      code: `export const POST = async (request: Request) => Response.json({});`,
      errors: [{ messageId: 'notWrapped' }],
    },
    {
      name: 'Wrapper aus fremdem Modul zählt nicht',
      filename: ROUTE,
      code: `
        import { withApi } from './fake';
        export const GET = withApi({ permission: null }, async () => []);
      `,
      errors: [{ messageId: 'notWrapped' }],
    },
    {
      name: 'lokal definierter gleichnamiger Wrapper zählt nicht',
      filename: ROUTE,
      code: `
        const withApi = (_: unknown, handler: unknown) => handler;
        export const GET = withApi({}, async () => []);
      `,
      errors: [{ messageId: 'notWrapped' }],
    },
    {
      name: 'Action-Wrapper in einer route.ts zählt nicht',
      filename: ROUTE,
      code: `
        import { authedAction } from '@/server/http';
        export const POST = authedAction({ permission: null, input: schema }, async () => 1);
      `,
      errors: [{ messageId: 'notWrapped' }],
    },
    {
      name: 'Wrapper-Ergebnis nachträglich verpackt',
      filename: ROUTE,
      code: `
        import { withApi } from '@/server/http';
        const inner = withApi({ permission: null }, async () => []);
        export const GET = (request: any, context: any) => inner(request, context);
      `,
      errors: [{ messageId: 'notWrapped' }],
    },
    {
      name: 'default-Export, Re-Export und Hilfsfunktion in route.ts',
      filename: ROUTE,
      code: `
        import { withApi } from '@/server/http';
        const GET = withApi({ permission: null }, async () => []);
        export { GET };
        export * from './other';
        export { POST } from './other';
        export default GET;
        export const helper = withApi({ permission: null }, async () => []);
      `,
      errors: [
        { messageId: 'noReExport' },
        { messageId: 'noReExport' },
        { messageId: 'noReExport' },
        { messageId: 'noDefault' },
        { messageId: 'unknownRouteExport' },
      ],
    },
    {
      name: 'let statt const',
      filename: ROUTE,
      code: `
        import { withApi } from '@/server/http';
        export let GET = withApi({ permission: null }, async () => []);
      `,
      errors: [{ messageId: 'notConst' }],
    },
    {
      name: 'Server Action ohne Wrapper',
      filename: ACTIONS,
      code: `
        'use server';
        export async function deleteSite(id: number) { return id; }
        export const renameSite = async (id: number) => id;
      `,
      errors: [{ messageId: 'nakedFunction' }, { messageId: 'notWrapped' }],
    },
    {
      name: 'Route-Wrapper und Konfigurationsnamen sind in Action-Dateien keine Ausnahme',
      filename: ACTIONS,
      code: `
        "use server";
        import { withApi } from '@/server/http';
        export const dynamic = 'force-dynamic';
        export const action = withApi({ permission: null }, async () => []);
        export default async function run() {}
      `,
      errors: [
        { messageId: 'notWrapped' },
        { messageId: 'notWrapped' },
        { messageId: 'noDefault' },
      ],
    },
    {
      name: 'destrukturierter Export',
      filename: ACTIONS,
      code: `
        'use server';
        import { authedAction } from '@/server/http';
        export const { a } = { a: authedAction({ permission: null, input: s }, async () => 1) };
      `,
      errors: [{ messageId: 'destructured' }],
    },
  ],
});

tester.run('no-inline-server-actions', plugin.rules!['no-inline-server-actions']!, {
  valid: [
    {
      name: 'Direktive am Dateianfang ist keine Inline-Action',
      filename: ACTIONS,
      code: `'use server';\nexport const x = 1;`,
    },
    {
      name: 'normale Funktionen',
      filename: PAGE,
      code: `export default function Page() { const s = 'use server'; return s; }`,
    },
  ],
  invalid: [
    {
      name: 'Inline-Action in einer Server Component',
      filename: PAGE,
      code: `
        export default function Page() {
          async function save(formData: FormData) {
            'use server';
            await db.insert(formData);
          }
          return <form action={save} />;
        }
      `,
      languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
      errors: [{ messageId: 'inline' }],
    },
    {
      name: 'Inline-Action als Pfeilfunktion',
      filename: PAGE,
      code: `const save = async () => { "use server"; return 1; };`,
      errors: [{ messageId: 'inline' }],
    },
  ],
});
