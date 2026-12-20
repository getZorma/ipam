/**
 * Mail-Vorlagen DE/EN (AP-B3). Reiner Text mit Platzhaltern `{name}`; die HTML-Fassung entsteht
 * daraus mit Escaping (Platzhalterwerte stammen teils aus Benutzereingaben).
 *
 * Gemeinsame Platzhalter: `name` (Anzeigename), `link`, `expires` (lesbares Datum), `email`,
 * `appName`. Fehlende Platzhalter werden leer ersetzt.
 */
import type { MailTemplate } from '../contracts/auth';
import type { Locale } from '../contracts/users';

interface TemplateText {
  subject: string;
  /** Absätze; ein Absatz `{link}` allein wird in HTML als Schaltfläche dargestellt. */
  paragraphs: string[];
}

const TEMPLATES: Record<MailTemplate, Record<Locale, TemplateText>> = {
  invite: {
    de: {
      subject: 'Einladung zu {appName}',
      paragraphs: [
        'Hallo {name},',
        'Sie wurden zu {appName} eingeladen. Über den folgenden Link legen Sie Ihr Passwort fest und melden sich an:',
        '{link}',
        'Der Link ist einmalig verwendbar und gültig bis {expires}.',
        'Falls Sie keine Einladung erwartet haben, können Sie diese Nachricht ignorieren.',
      ],
    },
    en: {
      subject: 'Invitation to {appName}',
      paragraphs: [
        'Hello {name},',
        'You have been invited to {appName}. Use the following link to set your password and sign in:',
        '{link}',
        'The link can be used once and is valid until {expires}.',
        'If you did not expect an invitation, you can ignore this message.',
      ],
    },
  },
  password_reset: {
    de: {
      subject: 'Passwort zurücksetzen – {appName}',
      paragraphs: [
        'Hallo {name},',
        'für Ihr Konto wurde das Zurücksetzen des Passworts angefordert. Über den folgenden Link legen Sie ein neues Passwort fest:',
        '{link}',
        'Der Link ist einmalig verwendbar und gültig bis {expires}. Ihre Zwei-Faktor-Anmeldung bleibt bestehen.',
        'Falls Sie das nicht angefordert haben, ignorieren Sie diese Nachricht – Ihr Passwort bleibt unverändert.',
      ],
    },
    en: {
      subject: 'Reset your password – {appName}',
      paragraphs: [
        'Hello {name},',
        'A password reset was requested for your account. Use the following link to set a new password:',
        '{link}',
        'The link can be used once and is valid until {expires}. Your two-factor sign-in remains in place.',
        'If you did not request this, ignore this message – your password stays unchanged.',
      ],
    },
  },
  password_changed: {
    de: {
      subject: 'Ihr Passwort wurde geändert – {appName}',
      paragraphs: [
        'Hallo {name},',
        'das Passwort Ihres Kontos bei {appName} wurde soeben geändert. Alle anderen Sitzungen wurden abgemeldet.',
        'Falls Sie das nicht waren, setzen Sie Ihr Passwort sofort zurück und informieren Sie Ihre Administration.',
      ],
    },
    en: {
      subject: 'Your password was changed – {appName}',
      paragraphs: [
        'Hello {name},',
        'The password of your {appName} account was just changed. All other sessions were signed out.',
        'If this was not you, reset your password immediately and inform your administrator.',
      ],
    },
  },
  account_locked: {
    de: {
      subject: 'Anmeldung vorübergehend gesperrt – {appName}',
      paragraphs: [
        'Hallo {name},',
        'nach mehreren fehlgeschlagenen Anmeldeversuchen ist die Anmeldung an Ihrem Konto bis {expires} gesperrt.',
        'Falls Sie das nicht waren, versucht möglicherweise jemand, Ihr Passwort zu erraten. Ändern Sie es bei Bedarf und aktivieren Sie die Zwei-Faktor-Anmeldung.',
      ],
    },
    en: {
      subject: 'Sign-in temporarily locked – {appName}',
      paragraphs: [
        'Hello {name},',
        'After several failed sign-in attempts, sign-in to your account is locked until {expires}.',
        'If this was not you, someone may be trying to guess your password. Change it if necessary and enable two-factor sign-in.',
      ],
    },
  },
  email_change: {
    de: {
      subject: 'Neue E-Mail-Adresse bestätigen – {appName}',
      paragraphs: [
        'Hallo {name},',
        'bitte bestätigen Sie, dass {email} künftig die E-Mail-Adresse Ihres Kontos bei {appName} sein soll:',
        '{link}',
        'Der Link ist gültig bis {expires}. Ohne Bestätigung bleibt die bisherige Adresse bestehen.',
      ],
    },
    en: {
      subject: 'Confirm your new e-mail address – {appName}',
      paragraphs: [
        'Hello {name},',
        'Please confirm that {email} should become the e-mail address of your {appName} account:',
        '{link}',
        'The link is valid until {expires}. Without confirmation, the previous address remains.',
      ],
    },
  },
  email_changed_notice: {
    de: {
      subject: 'E-Mail-Adresse geändert – {appName}',
      paragraphs: [
        'Hallo {name},',
        'die E-Mail-Adresse Ihres Kontos bei {appName} wurde auf {email} geändert. Nachrichten gehen künftig an die neue Adresse.',
        'Falls Sie das nicht waren, informieren Sie umgehend Ihre Administration.',
      ],
    },
    en: {
      subject: 'E-mail address changed – {appName}',
      paragraphs: [
        'Hello {name},',
        'The e-mail address of your {appName} account was changed to {email}. Messages will go to the new address from now on.',
        'If this was not you, inform your administrator immediately.',
      ],
    },
  },
};

const APP_NAME = 'Zorma IPAM';

function fill(text: string, data: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/g, (_, key: string) => data[key] ?? '');
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export interface RenderedMail {
  subject: string;
  text: string;
  html: string;
}

export function renderMail(
  template: MailTemplate,
  locale: Locale,
  input: Record<string, string>,
): RenderedMail {
  const source = TEMPLATES[template][locale] ?? TEMPLATES[template].de;
  // Zeilenumbrüche in Werten würden Header bzw. Absätze aufbrechen.
  const data: Record<string, string> = { appName: APP_NAME };
  for (const [key, value] of Object.entries(input)) data[key] = value.replace(/[\r\n]+/g, ' ');

  const subject = fill(source.subject, data);
  const text = source.paragraphs.map((p) => fill(p, data)).join('\n\n');
  const htmlParagraphs = source.paragraphs.map((p) => {
    if (p === '{link}' && data.link) {
      const href = escapeHtml(data.link);
      return `<p><a href="${href}" style="display:inline-block;padding:10px 16px;background:#111827;color:#ffffff;border-radius:6px;text-decoration:none">${href}</a></p>`;
    }
    return `<p>${escapeHtml(fill(p, data))}</p>`;
  });
  const html = `<!doctype html><html lang="${locale}"><body style="font-family:system-ui,sans-serif;font-size:14px;line-height:1.5;color:#111827">${htmlParagraphs.join('')}<p style="color:#6b7280;font-size:12px">${APP_NAME}</p></body></html>`;
  return { subject, text, html };
}

export const MAIL_TEMPLATE_TEXTS = TEMPLATES;
