import { describe, expect, it } from 'vitest';
import { buildConfig, parseEnvFile } from './config';
import { redact, registerSecret, clearRegisteredSecrets } from './redact';

describe('parseEnvFile', () => {
  it('liest KEY=VALUE mit Kommentaren und Anführungszeichen', () => {
    expect(
      parseEnvFile(
        [
          '# Kommentar',
          'BASE_URL=https://ipam.example.org',
          'export UPDATE_CHANNEL="beta"',
          "SMTP_FROM='IPAM <ipam@example.org>'",
          'X=1 # rest',
          'kaputt',
          '',
        ].join('\n'),
      ),
    ).toEqual({
      BASE_URL: 'https://ipam.example.org',
      UPDATE_CHANNEL: 'beta',
      SMTP_FROM: 'IPAM <ipam@example.org>',
      X: '1',
    });
  });
});

describe('buildConfig', () => {
  it('Standardwerte und Vorrang der Prozessumgebung', () => {
    const c = buildConfig(
      '/opt/zorma-ipam',
      { UPDATE_CHANNEL: 'beta', APP_REPLICAS: '2' },
      { APP_REPLICAS: '3' },
    );
    expect(c).toMatchObject({
      channel: 'beta',
      appReplicas: 3,
      stackName: 'ipam',
      db: { host: 'ipam_mariadb', user: 'ipam_migrate', name: 'ipam' },
      networks: { db: 'ipam_db_net', updater: 'ipam_updater_net' },
      appHealthUrl: 'http://ipam_app:3000/api/health/ready',
      auditRetentionDays: 0,
    });
    expect(c.stackEnv).toEqual({ UPDATE_CHANNEL: 'beta', APP_REPLICAS: '2' });
  });

  it('prüft Werte', () => {
    expect(() => buildConfig('/x', { UPDATE_CHANNEL: 'nightly' })).toThrow();
    expect(() => buildConfig('/x', { APP_REPLICAS: 'viele' })).toThrow();
    expect(() => buildConfig('/x', { BACKUP_AGE_RECIPIENTS: '-o /etc/passwd' })).toThrow();
    expect(() => buildConfig('/x', { IPAM_STACK_NAME: 'Bad Name' })).toThrow();
    expect(
      buildConfig('/x', { BACKUP_AGE_RECIPIENTS: `age1${'q'.repeat(58)}` }).backup.ageRecipients,
    ).toHaveLength(1);
  });
});

describe('redact', () => {
  it('maskiert registrierte Secrets und typische Muster', () => {
    registerSecret('supersecret123');
    expect(redact('login supersecret123 failed')).toBe('login *** failed');
    expect(redact('password=abc token: xyz')).toBe('password=*** token: ***');
    expect(redact('mysql://user:pw@host/db')).toBe('mysql://user:***@host/db');
    clearRegisteredSecrets();
  });
});
