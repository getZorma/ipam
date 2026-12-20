#!/usr/bin/env tsx
/**
 * Release-CLI (AP-B9). Läuft mit `pnpm exec tsx scripts/ci/release.ts <befehl> …`.
 *
 *   manifest   --tag vX.Y.Z --images <json> --out release.json [--min-upgrade-from X.Y.Z]
 *              [--previous-schema-version N] [--security-fix] [--changelog <datei>]
 *   sign       --manifest release.json --out release.json.sig      (Secret RELEASE_SIGNING_KEY)
 *   verify     --manifest release.json --signature release.json.sig --keys <public-keys.json>
 *   index      --manifest release.json --base-url <url> --dir <verzeichnis mit channels/*.json>
 *   pubkey                                                          (Secret RELEASE_SIGNING_KEY)
 *
 * `--images` ist eine JSON-Datei `{ app, updater, proxy, mariadb }` mit Digest-Referenzen.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { channelIndexSchema, releaseManifestSchema } from '@zorma-ipam/updater-contract';
import {
  type ChannelIndexes,
  applyRelease,
  buildManifest,
  deriveDbInfo,
  extractChangelog,
  hasSecurityMarker,
  loadPrivateKey,
  parsePublicKeys,
  parseTag,
  publicKeyBase64,
  releaseEntry,
  serializeManifest,
  signManifestBytes,
  verifyRelease,
} from './release-lib';

const fail = (message: string): never => {
  console.error(`::error::${message}`);
  process.exit(1);
};
const need = (value: string | undefined, name: string): string =>
  value ?? fail(`Option --${name} fehlt`);
const write = (path: string, content: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};

function signingKey() {
  const secret = process.env.RELEASE_SIGNING_KEY;
  if (!secret) fail('RELEASE_SIGNING_KEY ist nicht gesetzt (nur im Environment „release-signing“)');
  return loadPrivateKey(secret as string);
}

function main(argv: string[]) {
  const [command, ...rest] = argv;
  const { values } = parseArgs({
    args: rest,
    options: {
      tag: { type: 'string' },
      images: { type: 'string' },
      out: { type: 'string' },
      manifest: { type: 'string' },
      signature: { type: 'string' },
      keys: { type: 'string' },
      dir: { type: 'string' },
      'base-url': { type: 'string' },
      'min-upgrade-from': { type: 'string' },
      'min-docker-version': { type: 'string' },
      'previous-schema-version': { type: 'string' },
      'security-fix': { type: 'boolean' },
      changelog: { type: 'string' },
      'drizzle-dir': { type: 'string', default: 'drizzle' },
    },
  });

  switch (command) {
    case 'manifest': {
      const { version } = parseTag(need(values.tag, 'tag'));
      const images = JSON.parse(readFileSync(need(values.images, 'images'), 'utf8'));
      const changelogFile = values.changelog ?? 'CHANGELOG.md';
      const changelog = extractChangelog(readFileSync(changelogFile, 'utf8'), version);
      const manifest = buildManifest({
        version,
        images,
        minUpgradeFrom: values['min-upgrade-from'] ?? version.replace(/-beta\.\d+$/, ''),
        minDockerVersion: values['min-docker-version'],
        db: deriveDbInfo(
          values['drizzle-dir'] as string,
          Number(values['previous-schema-version'] ?? 0),
        ),
        securityFix: values['security-fix'] ?? hasSecurityMarker(changelog),
        changelog,
      });
      write(need(values.out, 'out'), serializeManifest(manifest));
      console.log(`Manifest ${manifest.version} (${manifest.channel}) geschrieben.`);
      return;
    }
    case 'sign': {
      const bytes = readFileSync(need(values.manifest, 'manifest'));
      write(need(values.out, 'out'), `${signManifestBytes(bytes, signingKey())}\n`);
      console.log('Signatur geschrieben.');
      return;
    }
    case 'pubkey':
      console.log(publicKeyBase64(signingKey()));
      return;
    case 'verify': {
      const raw = readFileSync(need(values.manifest, 'manifest'), 'utf8');
      const signature = readFileSync(need(values.signature, 'signature'), 'utf8');
      const keys = parsePublicKeys(readFileSync(need(values.keys, 'keys'), 'utf8'));
      const result = verifyRelease(raw, signature, keys);
      if (!result.ok) fail(`Manifest abgelehnt: ${result.reason}`);
      else
        console.log(`Manifest ${result.manifest.version} ist gültig (Schlüssel ${result.keyId}).`);
      return;
    }
    case 'index': {
      // Nur die Form wird geprüft (die Signatur prüft `verify`), so bleibt `index` ohne Public Keys nutzbar.
      const manifest = releaseManifestSchema.parse(
        JSON.parse(readFileSync(need(values.manifest, 'manifest'), 'utf8')),
      );
      const dir = need(values.dir, 'dir');
      const base = need(values['base-url'], 'base-url').replace(/\/+$/, '');
      const read = (channel: 'stable' | 'beta') => {
        const path = join(dir, `${channel}.json`);
        return existsSync(path)
          ? channelIndexSchema.parse(JSON.parse(readFileSync(path, 'utf8')))
          : null;
      };
      const indexes: ChannelIndexes = { stable: read('stable'), beta: read('beta') };
      const tag = `v${manifest.version}`;
      const updated = applyRelease(
        indexes,
        releaseEntry(manifest, {
          manifestUrl: `${base}/download/${tag}/release.json`,
          signatureUrl: `${base}/download/${tag}/release.json.sig`,
        }),
      );
      for (const channel of ['stable', 'beta'] as const) {
        write(join(dir, `${channel}.json`), `${JSON.stringify(updated[channel], null, 2)}\n`);
      }
      console.log(`Kanal-Indizes aktualisiert (neueste stabile: ${updated.stable.latest}).`);
      return;
    }
    default:
      fail(`Unbekannter Befehl: ${command ?? '(keiner)'}`);
  }
}

main(process.argv.slice(2));
