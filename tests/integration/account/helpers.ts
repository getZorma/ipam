/**
 * Hilfen für die Konto-Tests: Mailpit-API (deploy/compose.dev.yml) und Test-Mocks für AP-B1.
 * Mailpit wird von mehreren Worktrees geteilt – Tests suchen deshalb nach eindeutigen Empfängern.
 */
const MAILPIT_API = process.env.TEST_MAILPIT_API ?? 'http://127.0.0.1:8027';

interface MailpitSummary {
  ID: string;
  Subject: string;
  To: { Address: string }[];
}

export async function mailpitReachable(): Promise<boolean> {
  try {
    return (await fetch(`${MAILPIT_API}/api/v1/info`)).ok;
  } catch {
    return false;
  }
}

/** Wartet auf Mails an `to` (Versand läuft teils im Hintergrund). */
export async function mailsTo(
  to: string,
  options: { min?: number; timeoutMs?: number } = {},
): Promise<{ subject: string; text: string; html: string }[]> {
  const min = options.min ?? 1;
  const deadline = Date.now() + (options.timeoutMs ?? 5000);
  for (;;) {
    const search = await fetch(
      `${MAILPIT_API}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`,
    );
    const { messages } = (await search.json()) as { messages: MailpitSummary[] };
    if (messages.length >= min || Date.now() > deadline) {
      return Promise.all(
        messages.map(async (m) => {
          const detail = (await (await fetch(`${MAILPIT_API}/api/v1/message/${m.ID}`)).json()) as {
            Subject: string;
            Text: string;
            HTML: string;
          };
          return { subject: detail.Subject, text: detail.Text, html: detail.HTML };
        }),
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

export function linkToken(text: string, path: string): string {
  const match = new RegExp(`${path}/([A-Za-z0-9_-]{20,})`).exec(text);
  if (!match) throw new Error(`Kein Link ${path} in der Mail`);
  return match[1]!;
}

export const unique = (prefix: string) =>
  `${prefix}.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}@example.test`;

export const meta = { ip: '192.0.2.60', userAgent: 'vitest', requestId: 'account-test-01' };
