/**
 * Proxy (früher „Middleware“) – Besitzer AP-B1.
 *
 * KEINE Sicherheitsgrenze (Plan B §1.5): Der Proxy setzt nur Security-Header, die CSP mit Nonce
 * und eine Request-ID und leitet Seitenaufrufe ohne Session-Cookie zum Login. Ob ein Cookie
 * gültig ist und was ein Benutzer darf, prüfen ausschließlich die Wrapper und Services.
 *
 * Läuft getrennt vom übrigen Server-Code: keine Datenbank, keine gemeinsamen Module außer den
 * reinen Funktionen und Konstanten aus `security-headers.ts`.
 */
import { type NextRequest, NextResponse } from 'next/server';
import {
  API_CSP,
  CSP_HEADER,
  NONCE_HEADER,
  PROXY_DEV_ACTOR_COOKIE,
  PROXY_RETURN_TO_COOKIE,
  PROXY_SESSION_COOKIES,
  REQUEST_ID_HEADER,
  REQUEST_ID_PATTERN,
  baseSecurityHeaders,
  buildPageCsp,
  isPublicPage,
  returnToFor,
} from '@/server/http/security-headers';

const isHttps = (): boolean => (process.env.BASE_URL ?? '').startsWith('https://');
const isDev = (): boolean => process.env.NODE_ENV === 'development';

/** Dev-Attrappe aus AP-00: nur außerhalb der Produktion und nur mit `IPAM_DEV_AUTH=1`. */
function devAuthActive(): boolean {
  const flag = process.env.IPAM_DEV_AUTH;
  return process.env.NODE_ENV !== 'production' && (flag === '1' || flag === 'true');
}

function hasLoginCookie(request: NextRequest): boolean {
  if (PROXY_SESSION_COOKIES.some((name) => request.cookies.get(name)?.value)) return true;
  if (!devAuthActive()) return false;
  return Boolean(request.cookies.get(PROXY_DEV_ACTOR_COOKIE)?.value || process.env.IPAM_DEV_ACTOR);
}

function withHeaders(response: NextResponse, csp: string, requestId: string): NextResponse {
  for (const [name, value] of Object.entries(baseSecurityHeaders({ https: isHttps() }))) {
    response.headers.set(name, value);
  }
  response.headers.set(CSP_HEADER, csp);
  response.headers.set(REQUEST_ID_HEADER, requestId);
  return response;
}

export function proxy(request: NextRequest): NextResponse {
  const { pathname, search } = request.nextUrl;
  const incomingId = request.headers.get(REQUEST_ID_HEADER);
  // Eine Request-ID für den ganzen Request: Antwort-Header, Logs und Audit-Log stimmen überein.
  const requestId =
    incomingId && REQUEST_ID_PATTERN.test(incomingId) ? incomingId : crypto.randomUUID();
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(REQUEST_ID_HEADER, requestId);
  // Ein vom Client mitgeschickter Nonce-Header darf nie bis zur Seite durchdringen.
  requestHeaders.delete(NONCE_HEADER);

  if (pathname.startsWith('/api/')) {
    return withHeaders(
      NextResponse.next({ request: { headers: requestHeaders } }),
      API_CSP,
      requestId,
    );
  }

  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))));
  const csp = buildPageCsp({ nonce, dev: isDev(), https: isHttps() });

  // Seitenaufruf ohne Session-Cookie ⇒ Login. Nur für Navigationen (GET/HEAD); Server Actions
  // (POST) antworten selbst mit `unauthenticated`.
  const isNavigation = request.method === 'GET' || request.method === 'HEAD';
  if (isNavigation && !isPublicPage(pathname) && !hasLoginCookie(request)) {
    const response = NextResponse.redirect(new URL('/login', request.url));
    const returnTo = returnToFor(pathname, search);
    if (returnTo) {
      response.cookies.set(PROXY_RETURN_TO_COOKIE, returnTo, {
        httpOnly: true,
        sameSite: 'lax',
        secure: isHttps(),
        path: '/',
        maxAge: 600,
      });
    }
    return withHeaders(response, csp, requestId);
  }

  // Next.js liest die CSP aus den Request-Headern und versieht seine Skripte mit dem Nonce.
  requestHeaders.set(NONCE_HEADER, nonce);
  requestHeaders.set(CSP_HEADER, csp);
  return withHeaders(NextResponse.next({ request: { headers: requestHeaders } }), csp, requestId);
}

export const config = {
  matcher: [
    /*
     * Alles außer statischen Dateien: `_next/static`, `_next/image` und Dateien aus `public/`
     * (Icons, robots.txt …). API-Routen laufen mit (Request-ID, restriktive CSP).
     */
    '/((?!_next/static|_next/image|favicon\\.ico|icon\\.svg|robots\\.txt|.*\\.(?:png|jpg|jpeg|gif|webp|svg|ico|txt|woff2?)$).*)',
  ],
};
