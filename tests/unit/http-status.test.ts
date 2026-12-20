/**
 * Seiten antworten mit dem richtigen HTTP-Status: `notFound()` ⇒ 404, `redirect()` ⇒ 307.
 *
 * Next.js legt den Status mit dem Beginn des Streamings fest. Ein `loading.tsx` (oder eine
 * Suspense-Grenze um die Seite) startet das Streaming mit 200, bevor die Seite ihre Daten
 * geladen hat – ein späteres `notFound()` zeigt dann zwar die „Nicht gefunden“-Seite, aber mit
 * Status 200 (Befund der Abnahme: Portal-Seiten mit fremder ID). Deshalb gibt es unter `src/app`
 * bewusst kein `loading.tsx`; Ladezustände gehören in Client-Komponenten (`LoadingState`).
 */
import { globSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const appRoot = path.resolve(import.meta.dirname, '../../src/app');

describe('HTTP-Status von Seiten', () => {
  it('kein loading.tsx unter src/app (würde 404 und Redirects zu HTTP 200 machen)', () => {
    expect(globSync('**/loading.{ts,tsx,js,jsx}', { cwd: appRoot })).toEqual([]);
  });
});
