import { defineConfig } from 'drizzle-kit';

/**
 * drizzle-kit wird nur zum Erzeugen der SQL-Dateien benutzt (`pnpm db:generate`).
 * Ausgeführt werden Migrationen ausschließlich über `scripts/migrate.mjs`.
 */
export default defineConfig({
  dialect: 'mysql',
  schema: './src/server/db/schema/index.ts',
  out: './drizzle',
  breakpoints: true,
  dbCredentials: {
    url: process.env.DATABASE_URL ?? 'mysql://ipam:ipam@127.0.0.1:3307/ipam',
  },
});
