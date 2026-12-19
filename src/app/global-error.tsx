'use client';

import './globals.css';

/**
 * Letzte Fehlergrenze (ersetzt das Root-Layout): ohne Provider und ohne Übersetzungskontext,
 * daher zweisprachig fest verdrahtet.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="de">
      <body className="flex min-h-svh flex-col items-center justify-center gap-3 bg-background p-6 text-center font-sans text-foreground antialiased">
        <h1 className="text-xl font-semibold">Zorma IPAM – Fehler / Error</h1>
        <p className="max-w-md text-sm text-muted-foreground">
          Die Anwendung konnte nicht geladen werden. / The application could not be loaded.
        </p>
        {error.digest ? (
          <p className="ip-text text-xs text-muted-foreground">Ref: {error.digest}</p>
        ) : null}
        <button
          type="button"
          onClick={reset}
          className="h-8 rounded-lg border border-input px-3 text-sm hover:bg-muted"
        >
          Erneut versuchen / Try again
        </button>
      </body>
    </html>
  );
}
