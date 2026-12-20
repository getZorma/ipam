#!/usr/bin/env node
// @ts-check
/**
 * Container-Healthcheck der App (Vertrag aus AP-00, Besitzer: AP-B5).
 * Fragt `GET /api/health/live` auf localhost ab; Exit 0 = gesund.
 */
const port = process.env.PORT ?? '3000';
try {
  const response = await fetch(`http://127.0.0.1:${port}/api/health/live`, {
    signal: AbortSignal.timeout(3000),
  });
  process.exit(response.ok ? 0 : 1);
} catch {
  process.exit(1);
}
