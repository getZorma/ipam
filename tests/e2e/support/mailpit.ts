/**
 * Mailpit (SMTP-Attrappe aus `deploy/compose.dev.yml`): Mails per API lesen. Die Instanz wird von
 * mehreren Worktrees geteilt – gelesen und gelöscht wird deshalb immer nur nach Empfänger.
 */
import { MAILPIT_URL } from './env';

interface MessageSummary {
  ID: string;
  Subject: string;
  Created: string;
  To: { Address: string }[];
}

export interface Mail {
  id: string;
  subject: string;
  text: string;
  html: string;
  /** Alle Links aus Text und HTML. */
  links: string[];
}

async function search(recipient: string): Promise<MessageSummary[]> {
  const url = `${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:"${recipient}"`)}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Mailpit: ${response.status} für ${url}`);
  return ((await response.json()) as { messages: MessageSummary[] }).messages;
}

/** Wartet auf eine Mail an `recipient` (neueste zuerst), optional mit Betreff-Muster. */
export async function waitForMail(
  recipient: string,
  options: { subject?: RegExp; timeoutMs?: number; after?: Date } = {},
): Promise<Mail> {
  const deadline = Date.now() + (options.timeoutMs ?? 20_000);
  for (;;) {
    const messages = (await search(recipient)).filter(
      (message) =>
        (!options.subject || options.subject.test(message.Subject)) &&
        (!options.after || new Date(message.Created) >= options.after),
    );
    const newest = messages[0];
    if (newest) {
      const response = await fetch(`${MAILPIT_URL}/api/v1/message/${newest.ID}`);
      const body = (await response.json()) as { Text: string; HTML: string; Subject: string };
      const links = [...`${body.Text}\n${body.HTML}`.matchAll(/https?:\/\/[^\s"'<>)\]]+/g)].map(
        (match) => match[0].replace(/&amp;/g, '&'),
      );
      return {
        id: newest.ID,
        subject: body.Subject,
        text: body.Text,
        html: body.HTML,
        links: [...new Set(links)],
      };
    }
    if (Date.now() > deadline) {
      throw new Error(
        `Keine Mail an ${recipient} innerhalb der Wartezeit (Mailpit: ${MAILPIT_URL})`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

/** Entfernt die Mails dieses Laufs (nur Empfänger der Testdomänen). */
export async function clearMailbox(): Promise<void> {
  for (const domain of ['e2e.example.test', 'alpha.example.test', 'beta.example.test']) {
    const url = `${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:${domain}`)}`;
    await fetch(url, { method: 'DELETE' }).catch(() => null);
  }
}

/** Erster Link einer Mail, dessen Pfad mit `prefix` beginnt – als Pfad relativ zur App. */
export function linkPath(mail: Mail, prefix: string): string {
  for (const link of mail.links) {
    const url = new URL(link);
    if (url.pathname.startsWith(prefix)) return `${url.pathname}${url.search}`;
  }
  throw new Error(`Kein Link mit ${prefix} in der Mail „${mail.subject}“:\n${mail.text}`);
}
