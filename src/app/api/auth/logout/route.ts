import { loginService } from '@/server/auth/login-service';
import { publicApi } from '@/server/http/wrappers';

/**
 * Session beenden (AP-B1). Ohne Anmeldung aufrufbar (eine abgelaufene Session soll sich
 * ebenfalls „abmelden“ lassen), aber nur von der eigenen Herkunft (CSRF-Prüfung des Wrappers).
 * Formulare erhalten eine Weiterleitung zum Login, Skripte `204 No Content`.
 */
export const POST = publicApi({}, async ({ request, meta }) => {
  await loginService.logout(meta);
  const wantsHtml = request.headers.get('accept')?.includes('text/html') ?? false;
  if (!wantsHtml) return undefined;
  // Relatives Ziel: unabhängig davon, unter welchem Host der Request intern ankam.
  return new Response(null, { status: 303, headers: { location: '/login' } });
});
