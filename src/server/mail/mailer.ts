/**
 * Mail-Versand per SMTP (AP-B3, Plan B §1.3; Gesamtplan §2: `SMTP_SECURITY = none | starttls | tls`).
 *
 *   none      unverschlüsselt (nur interne Relays bzw. Entwicklung mit Mailpit)
 *   starttls  STARTTLS wird erzwungen (Port 587) – Verbindung scheitert, wenn der Server es nicht kann
 *   tls       implizites TLS (Port 465)
 *
 * Ohne `SMTP_HOST` ist der Mailer nicht konfiguriert: Einladungs-Links zeigt dann die Oberfläche
 * dem Einladenden an; Reset-Mails entfallen.
 */
import 'server-only';
import nodemailer, { type Transporter } from 'nodemailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport';
import { type Env, getEnv } from '../config/env';
import type { Mailer } from '../contracts/auth';
import { logger } from '../log';
import { renderMail } from './templates';

export function smtpTransportOptions(env: Env): SMTPTransport.Options {
  const security = env.SMTP_SECURITY;
  return {
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: security === 'tls',
    requireTLS: security === 'starttls',
    ignoreTLS: security === 'none',
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD ?? '' } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
    tls: { minVersion: 'TLSv1.2' },
  };
}

export function defaultFrom(env: Env): string {
  return env.SMTP_FROM ?? `Zorma IPAM <noreply@${new URL(env.BASE_URL).hostname}>`;
}

let cached: { key: string; transporter: Transporter } | undefined;

function transporter(): Transporter {
  const env = getEnv();
  const options = smtpTransportOptions(env);
  const key = JSON.stringify([options.host, options.port, env.SMTP_SECURITY, env.SMTP_USER]);
  if (cached?.key !== key) cached = { key, transporter: nodemailer.createTransport(options) };
  return cached.transporter;
}

export const mailer: Mailer = {
  isConfigured() {
    return !!getEnv().SMTP_HOST;
  },

  async send(message) {
    if (!this.isConfigured()) throw new Error('SMTP ist nicht konfiguriert');
    const rendered = renderMail(message.template, message.locale, message.data);
    await transporter().sendMail({
      from: defaultFrom(getEnv()),
      to: message.to,
      subject: rendered.subject,
      text: rendered.text,
      html: rendered.html,
    });
    logger.info({ template: message.template }, 'Mail versendet');
  },

  async verify() {
    if (!this.isConfigured()) return { ok: false, error: 'not_configured' };
    try {
      await transporter().verify();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
};

/** Versand ohne Warten (Antwortzeit verrät nichts); Fehler werden nur geloggt. */
export function sendInBackground(message: Parameters<Mailer['send']>[0]): void {
  if (!mailer.isConfigured()) return;
  mailer.send(message).catch((error: unknown) => {
    logger.error(
      { template: message.template, err: error instanceof Error ? error.message : error },
      'Mailversand fehlgeschlagen',
    );
  });
}
