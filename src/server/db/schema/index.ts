/**
 * Vollständiges Drizzle-Schema (AP-00). Änderungen nur über den Koordinator:
 * Schema anpassen → `pnpm db:generate` → SQL prüfen → Expand/Contract-Regel beachten.
 */
export * from './core';
export * from './ipam';
export * from './users';
export * from './auth';
export * from './system';
export * from './vpn';
