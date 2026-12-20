import type { ReactNode } from 'react';

/** Rahmen für Login, Einladung, Passwort-Reset: zentrierte Karte ohne Navigation. Besitzer: AP-B1. */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-svh items-center justify-center bg-muted/40 p-6">
      <div className="w-full max-w-md rounded-xl border bg-card p-8 shadow-sm">{children}</div>
    </div>
  );
}
