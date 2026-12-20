/**
 * Home-Realm-Discovery der Login-Seite: Gehört die Domain der E-Mail-Adresse zu den
 * Entra-Domain-Hinweisen (`/admin/auth`), führt die Anmeldung direkt zu Microsoft.
 * Verglichen wird die ganze Domain (keine Subdomains), ohne Groß-/Kleinschreibung.
 */
export function matchesDomainHint(email: string, hints: readonly string[]): boolean {
  const value = email.trim().toLowerCase();
  const at = value.lastIndexOf('@');
  if (at < 1) return false;
  const domain = value.slice(at + 1);
  return domain.length > 0 && hints.some((hint) => hint.toLowerCase() === domain);
}

/** Start des Entra-Logins mit vorbelegter Adresse (`login_hint`) und Rücksprungziel. */
export function entraStartUrl(options: { loginHint?: string; returnTo?: string } = {}): string {
  const query = new URLSearchParams();
  if (options.loginHint) query.set('loginHint', options.loginHint.trim());
  if (options.returnTo) query.set('returnTo', options.returnTo);
  const text = query.toString();
  return text ? `/api/auth/entra/start?${text}` : '/api/auth/entra/start';
}
