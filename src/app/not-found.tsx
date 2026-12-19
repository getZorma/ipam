import Link from 'next/link';

// Grundfassung aus AP-00 – Besitzer: AP-05.
export default function NotFound() {
  return (
    <div className="flex min-h-svh flex-col items-center justify-center gap-3 p-6 text-center">
      <h1 className="text-2xl font-semibold">Nicht gefunden</h1>
      <p className="text-sm text-muted-foreground">
        Die Seite existiert nicht oder Sie haben keinen Zugriff darauf.
      </p>
      <Link className="text-sm text-primary underline-offset-4 hover:underline" href="/">
        Zur Übersicht
      </Link>
    </div>
  );
}
