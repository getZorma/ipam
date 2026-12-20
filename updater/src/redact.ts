/**
 * Schutz vor Secrets in Journal und Logs: Jeder aus einer Datei gelesene Geheimwert wird hier
 * registriert und in allen Meldungen durch `***` ersetzt. Zusätzlich werden typische
 * `password=…`-Fragmente maskiert.
 */
const secrets = new Set<string>();

export function registerSecret(value: string): void {
  const trimmed = value.trim();
  if (trimmed.length >= 4) secrets.add(trimmed);
}

export function clearRegisteredSecrets(): void {
  secrets.clear();
}

const PATTERNS: readonly RegExp[] = [
  /((?:password|passwd|pwd|secret|token)\s*[=:]\s*)("[^"]*"|'[^']*'|\S+)/gi,
  /(mysql:\/\/[^:/\s]+:)([^@\s]+)(@)/gi,
];

export function redact(message: string): string {
  let out = message;
  for (const secret of secrets) {
    if (out.includes(secret)) out = out.split(secret).join('***');
  }
  out = out.replace(PATTERNS[0]!, '$1***');
  out = out.replace(PATTERNS[1]!, '$1***$3');
  return out;
}
