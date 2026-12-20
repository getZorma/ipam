import { afterEach, describe, expect, it } from 'vitest';
import { getEnv, resetEnvCache } from '../config/env';
import { MAIL_TEMPLATES } from '../contracts/auth';
import { defaultFrom, mailer, smtpTransportOptions } from './mailer';
import { MAIL_TEMPLATE_TEXTS, renderMail } from './templates';

function withEnv(values: Record<string, string | undefined>) {
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetEnvCache();
  return getEnv();
}

afterEach(() => {
  withEnv({
    SMTP_HOST: undefined,
    SMTP_PORT: undefined,
    SMTP_SECURITY: undefined,
    SMTP_USER: undefined,
    SMTP_PASSWORD: undefined,
    SMTP_FROM: undefined,
  });
});

describe('SMTP_SECURITY', () => {
  it('none: unverschlüsselt, STARTTLS wird ignoriert', () => {
    const options = smtpTransportOptions(withEnv({ SMTP_HOST: 'relay', SMTP_SECURITY: 'none' }));
    expect(options).toMatchObject({ secure: false, requireTLS: false, ignoreTLS: true });
    expect(options.auth).toBeUndefined();
  });

  it('starttls (Standard): STARTTLS erzwungen', () => {
    const options = smtpTransportOptions(withEnv({ SMTP_HOST: 'relay', SMTP_PORT: '587' }));
    expect(options).toMatchObject({
      host: 'relay',
      port: 587,
      secure: false,
      requireTLS: true,
      ignoreTLS: false,
    });
  });

  it('tls: implizites TLS, Anmeldung mit Benutzer/Passwort', () => {
    const options = smtpTransportOptions(
      withEnv({
        SMTP_HOST: 'smtp.example.test',
        SMTP_PORT: '465',
        SMTP_SECURITY: 'tls',
        SMTP_USER: 'ipam',
        SMTP_PASSWORD: 'geheim',
      }),
    );
    expect(options).toMatchObject({ secure: true, requireTLS: false, port: 465 });
    expect(options.auth).toEqual({ user: 'ipam', pass: 'geheim' });
  });

  it('ohne SMTP_HOST nicht konfiguriert; Absender aus BASE_URL', async () => {
    const env = withEnv({ SMTP_HOST: undefined });
    expect(mailer.isConfigured()).toBe(false);
    await expect(mailer.verify()).resolves.toEqual({ ok: false, error: 'not_configured' });
    expect(defaultFrom(env)).toBe('Zorma IPAM <noreply@localhost>');
    expect(defaultFrom(withEnv({ SMTP_FROM: 'IPAM <a@b.c>' }))).toBe('IPAM <a@b.c>');
  });
});

describe('Mail-Vorlagen', () => {
  it('jede Vorlage gibt es auf Deutsch und Englisch mit gleichen Platzhaltern', () => {
    for (const template of MAIL_TEMPLATES) {
      const de = MAIL_TEMPLATE_TEXTS[template].de;
      const en = MAIL_TEMPLATE_TEXTS[template].en;
      const placeholders = (t: typeof de) =>
        [...`${t.subject}${t.paragraphs.join('')}`.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
      expect(placeholders(en)).toEqual(placeholders(de));
    }
  });

  it('setzt Platzhalter ein und escaped HTML; keine Zeilenumbrüche aus Werten', () => {
    const mail = renderMail('invite', 'de', {
      name: '<script>x</script>\r\nBcc: evil@example.test',
      link: 'https://ipam.example.test/invite/abc?x=1&y=2',
      expires: '26.12.2026',
    });
    expect(mail.subject).toBe('Einladung zu Zorma IPAM');
    expect(mail.text).toContain('https://ipam.example.test/invite/abc?x=1&y=2');
    expect(mail.text).not.toMatch(/\r|\nBcc/);
    expect(mail.html).not.toContain('<script>');
    expect(mail.html).toContain('&lt;script&gt;');
    expect(mail.html).toContain('href="https://ipam.example.test/invite/abc?x=1&amp;y=2"');
    expect(renderMail('invite', 'en', { name: 'A' }).subject).toBe('Invitation to Zorma IPAM');
  });
});
