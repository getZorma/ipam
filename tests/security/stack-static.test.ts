/**
 * Statische Prüfung des Stacks (AP-17, Plan B §3.2/§4.1): Die App hat keinen Docker-Socket,
 * läuft als non-root mit read-only Root-Dateisystem und ohne Capabilities; den Socket bekommt
 * ausschließlich der Updater, der nur im internen Netz erreichbar ist.
 *
 * Bewusst ohne YAML-Bibliothek: `deploy/stack.yml` wird in die Blöcke der Dienste zerlegt und
 * je Block geprüft – so bleibt der Test frei von zusätzlichen Abhängigkeiten.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = path.resolve(import.meta.dirname, '../..');
const read = (file: string) => readFileSync(path.join(repoRoot, file), 'utf8');
/** Kommentare entfernen – geprüft wird, was Docker sieht. */
const stripComments = (text: string) =>
  text
    .split('\n')
    .map((line) => line.replace(/(^|\s)#.*$/, ''))
    .join('\n');

const stack = stripComments(read('deploy/stack.yml'));

/** Inhalt eines Top-Level-Abschnitts (`services:`, `networks:` …). */
function section(name: string): string {
  const lines = stack.split('\n');
  const start = lines.findIndex((line) => line === `${name}:`);
  if (start < 0) throw new Error(`Abschnitt ${name} fehlt`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^\S/.test(line));
  return rest.slice(0, end < 0 ? undefined : end).join('\n');
}

/** Blöcke der zweiten Ebene eines Abschnitts: Name → Text. */
function blocks(sectionText: string): Record<string, string> {
  const result: Record<string, string> = {};
  let current: string | null = null;
  for (const line of sectionText.split('\n')) {
    const match = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (match) {
      current = match[1]!;
      result[current] = '';
    } else if (current) {
      result[current] += `${line}\n`;
    }
  }
  return result;
}

const services = blocks(section('services'));
const networks = blocks(section('networks'));
const SOCKET = /docker\.sock/;

describe('deploy/stack.yml', () => {
  it('enthält genau die erwarteten Dienste', () => {
    expect(Object.keys(services).sort()).toEqual(
      ['app', 'backup', 'dbgrants', 'mariadb', 'proxy', 'updater'].sort(),
    );
  });

  it('kein Docker-Socket in der App – nur der Updater bekommt ihn', () => {
    const withSocket = Object.entries(services)
      .filter(([, text]) => SOCKET.test(text))
      .map(([name]) => name);
    expect(withSocket).toEqual(['updater']);
    expect(services.app).not.toMatch(/\/var\/run|\/run\/docker|containerd/);
    expect(services.app).not.toMatch(/DOCKER_HOST|DOCKER_CONFIG/);
  });

  it('App: non-root, read-only, ohne Capabilities, ohne Host-Pfade und ohne Ports', () => {
    const app = services.app!;
    expect(app).toMatch(/^ {4}user: '10001:10001'$/m);
    expect(app).toMatch(/^ {4}read_only: true$/m);
    expect(app).toMatch(/^ {4}cap_drop: \[ALL\]$/m);
    expect(app).not.toMatch(/cap_add|privileged|pid:|ipc:|network_mode|devices:|security_opt/);
    expect(app).not.toMatch(/type: bind/);
    expect(app).not.toMatch(/^ {4}ports:/m);
    // Schreibbar sind nur zwei tmpfs.
    const mounts = [...app.matchAll(/type: (\w+), target: ([^,\s}]+)/g)].map(
      (m) => `${m[1]}:${m[2]}`,
    );
    expect(mounts.sort()).toEqual(['tmpfs:/app/.next/cache', 'tmpfs:/tmp']);
    expect(app).toMatch(/NODE_ENV: production/);
  });

  it('App: nur der DML-Benutzer der Datenbank, keine Root- oder Migrations-Zugangsdaten', () => {
    const app = services.app!;
    expect(app).toMatch(/DB_USER: \$\{DB_USER:-ipam_app\}/);
    expect(app).not.toMatch(/db_root_password|db_migrate_password|DB_MIGRATE|MARIADB_ROOT/);
    // Secrets kommen als Datei, nie als Klartext-Variable.
    for (const name of [
      'DB_PASSWORD',
      'APP_SECRET_KEY',
      'APP_ENCRYPTION_KEY',
      'UPDATER_TOKEN',
      'SMTP_PASSWORD',
      'ENTRA_CLIENT_SECRET',
    ]) {
      expect(app, name).toMatch(new RegExp(`^ {6}${name}_FILE: /run/secrets/`, 'm'));
      expect(app, name).not.toMatch(new RegExp(`^ {6}${name}:`, 'm'));
    }
  });

  it('nur der Proxy veröffentlicht Ports', () => {
    const publishing = Object.entries(services)
      .filter(([, text]) => /^ {4}ports:/m.test(text))
      .map(([name]) => name);
    expect(publishing).toEqual(['proxy']);
    expect(services.proxy).not.toMatch(/3306|9000|3000/);
  });

  it('Updater: nur im internen, verschlüsselten Netz; Datenbank ohne Ausgang', () => {
    expect(services.updater).toMatch(/^ {4}networks: \[updater_net\]$/m);
    expect(services.mariadb).toMatch(/^ {4}networks: \[db_net\]$/m);
    expect(services.backup).toMatch(/^ {4}networks: \[db_net\]$/m);
    expect(services.dbgrants).toMatch(/^ {4}networks: \[db_net\]$/m);
    expect(services.proxy).toMatch(/^ {4}networks: \[edge_net\]$/m);
    expect(networks.updater_net).toMatch(/internal: true/);
    expect(networks.updater_net).toMatch(/encrypted: 'true'/);
    expect(networks.db_net).toMatch(/internal: true/);
    // Der Proxy erreicht weder Datenbank noch Updater.
    expect(services.proxy).not.toMatch(/db_net|updater_net/);
  });

  it('kein Dienst ist privilegiert; Capabilities nur NET_BIND_SERVICE am Proxy', () => {
    for (const [name, text] of Object.entries(services)) {
      expect(text, name).not.toMatch(/privileged|pid: host|network_mode|security_opt|devices:/);
      if (name !== 'mariadb') {
        expect(text, name).toMatch(/^ {4}read_only: true$/m);
        expect(text, name).toMatch(/^ {4}cap_drop: \[ALL\]$/m);
      }
      const capAdd = /cap_add: \[([^\]]*)\]/.exec(text)?.[1];
      expect(capAdd, name).toBe(name === 'proxy' ? 'NET_BIND_SERVICE' : undefined);
    }
  });

  it('Images kommen als Variable aus dem signierten Manifest, nie fest verdrahtet oder „latest“', () => {
    for (const [name, text] of Object.entries(services)) {
      const image = /^ {4}image: (.+)$/m.exec(text)?.[1];
      expect(image, name).toMatch(/^\$\{IPAM_IMAGE_[A-Z]+:\?[^}]+\}$/);
    }
    expect(stack).not.toMatch(/:latest/);
  });

  it('alle Secrets sind extern (von setup.sh angelegt), keines steht in der Datei', () => {
    const secrets = blocks(section('secrets'));
    expect(Object.keys(secrets).length).toBeGreaterThanOrEqual(8);
    for (const [name, text] of Object.entries(secrets)) {
      expect(text, name).toMatch(/external: true/);
      expect(text, name).not.toMatch(/file:|environment:/);
    }
  });
});

describe('Images und Proxy', () => {
  it('App-Image: non-root, ohne Docker-CLI und ohne Build-Werkzeuge in der Laufzeitschicht', () => {
    const dockerfile = stripComments(read('deploy/docker/app.Dockerfile'));
    const runtime = dockerfile.slice(dockerfile.indexOf('AS runtime'));
    expect(runtime).toMatch(/^USER 10001:10001$/m);
    expect(
      runtime
        .trimEnd()
        .split('\n')
        .findLast((line) => line.startsWith('USER')),
    ).toBe('USER 10001:10001');
    expect(runtime).not.toMatch(/docker(-cli|\.io\/library\/docker|:[0-9]+-cli)|docker\.sock/);
    expect(runtime).not.toMatch(/apt-get install|pnpm install|npm install/);
    expect(runtime).toMatch(/NODE_ENV=production/);
  });

  it('Caddy: Admin-API aus, Health-Endpunkte von außen gesperrt, HSTS', () => {
    const caddyfile = stripComments(read('deploy/caddy/Caddyfile'));
    expect(caddyfile).toMatch(/^\s*admin off$/m);
    expect(caddyfile).toMatch(/@health path \/api\/health \/api\/health\/\*/);
    expect(caddyfile).toMatch(/respond @health 404/);
    expect(caddyfile).toMatch(/Strict-Transport-Security "max-age=\d{8,}/);
    // Die Dev-Attrappe ist in der Produktion nicht erreichbar (zusätzlich zu NODE_ENV).
    expect(caddyfile).not.toMatch(/trusted_proxies/);
  });

  it('die Dev-Attrappe ist an NODE_ENV gebunden und steht in keiner Produktionsdatei', () => {
    expect(stack).not.toMatch(/IPAM_DEV_AUTH|IPAM_DEV_ACTOR|IPAM_UI_MOCKS/);
    expect(stripComments(read('deploy/docker/app.Dockerfile'))).not.toMatch(
      /IPAM_DEV_AUTH|IPAM_DEV_ACTOR|IPAM_UI_MOCKS/,
    );
  });
});
