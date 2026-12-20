// @ts-check
/**
 * Vorlader für Skripte, die Server-Code außerhalb von Next.js ausführen (z. B. `db:seed:demo`):
 * Das Paket `server-only` wirft außerhalb des React-Server-Bundles – hier wird es durch ein
 * leeres Modul ersetzt (wie `tests/setup/server-only.ts` für Vitest).
 */
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'server-only') {
      return { url: 'data:text/javascript,export{}', format: 'module', shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
