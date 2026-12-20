/**
 * Security-Header und Content-Security-Policy (Plan B §4.1) – Besitzer AP-B1.
 *
 * Reine Funktionen ohne Abhängigkeiten: `src/proxy.ts` läuft getrennt vom übrigen Server-Code
 * und importiert nur diese Datei. Statische Header (nosniff, X-Frame-Options, Referrer-Policy,
 * Permissions-Policy) setzt zusätzlich `next.config.ts` für jede Antwort.
 */

export const NONCE_HEADER = 'x-nonce';
export const CSP_HEADER = 'Content-Security-Policy';

/*
 * Namen, die der Proxy kennen muss, ohne Server-Module zu laden. Sie stehen hier ein zweites
 * Mal; `security-headers.test.ts` hält sie mit den Originalen synchron.
 */
/** `SESSION_COOKIE` / `SESSION_COOKIE_DEV` aus `src/server/contracts/auth.ts`. */
export const PROXY_SESSION_COOKIES = ['__Host-ipam_session', 'ipam_session'] as const;
/** `DEV_ACTOR_COOKIE` aus `src/server/auth/dev-auth.ts`. */
export const PROXY_DEV_ACTOR_COOKIE = 'ipam_dev_actor';
/** `RETURN_TO_COOKIE` aus `src/server/auth/csrf.ts`. */
export const PROXY_RETURN_TO_COOKIE = 'ipam_return_to';
/** `REQUEST_ID_HEADER` aus `src/server/http/request-meta.ts`. */
export const REQUEST_ID_HEADER = 'x-request-id';
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,64}$/;

export interface CspOptions {
  nonce: string;
  /** `next dev`: React braucht `eval` für Fehler-Stacks, HMR eine WebSocket-Verbindung. */
  dev: boolean;
  /** Öffentliche URL ist HTTPS ⇒ `upgrade-insecure-requests`. */
  https: boolean;
}

/**
 * CSP für HTML-Seiten. Skripte nur mit Nonce (bzw. von Skripten mit Nonce nachgeladen), keine
 * Plugins, kein Einbetten in fremde Seiten, Formulare nur an die eigene Herkunft.
 *
 * `style-src 'unsafe-inline'`: Die UI-Bibliotheken (Radix, Recharts, Sonner) setzen
 * `style`-Attribute bzw. fügen Stylesheets zur Laufzeit ein; ohne ausführbare Skripte ist das
 * Restrisiko gering.
 */
export function buildPageCsp({ nonce, dev, https }: CspOptions): string {
  const directives: string[] = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self'${dev ? ' ws: wss:' : ''}`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "frame-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];
  if (https) directives.push('upgrade-insecure-requests');
  return directives.join('; ');
}

/** API-Antworten sind nie Dokumente: nichts laden, nicht einbetten. */
export const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'";

/** Header, die der Proxy jeder Antwort mitgibt (zusätzlich zur CSP). */
export function baseSecurityHeaders(options: { https: boolean }): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
  };
  // HSTS nur über HTTPS – und ohne `includeSubDomains`, weil die App die übrigen Hosts der
  // Domain nicht kennt.
  if (options.https) headers['Strict-Transport-Security'] = 'max-age=31536000';
  return headers;
}

/** Seiten, die ohne Anmeldung erreichbar sind (Login, Einladung, Passwort-Reset, Hinweise). */
export const PUBLIC_PAGE_PREFIXES = [
  '/login',
  '/forgot-password',
  '/reset-password',
  '/invite',
  '/no-access',
] as const;

export function isPublicPage(pathname: string): boolean {
  return PUBLIC_PAGE_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

/**
 * Rücksprungziel für die Weiterleitung zum Login: nur relative Pfade der eigenen Anwendung,
 * nie die Startseite (dorthin führt der Login ohnehin) und nie API-Pfade.
 */
export function returnToFor(pathname: string, search: string): string | null {
  if (!pathname.startsWith('/') || pathname.startsWith('//')) return null;
  if (pathname === '/' || pathname.startsWith('/api/') || isPublicPage(pathname)) return null;
  const target = `${pathname}${search}`;
  if (target.length > 1024 || /[\\\r\n]/.test(target)) return null;
  return target;
}
