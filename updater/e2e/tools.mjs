#!/usr/bin/env node
// Hilfsprogramm des E2E-Tests (nur Node-Bordmittel):
//   tools.mjs keygen <dir>                       Ed25519-Testschlüssel → <dir>/key.pem, gibt trusted-keys-JSON aus
//   tools.mjs manifest <keydir> <outdir> <json>  signiertes release.json(+.sig) aus einem JSON-Objekt
//   tools.mjs api <METHOD> <path> [body] [--replay]   signierter Aufruf der Updater-API
//                                                (UPDATER_URL, UPDATER_TOKEN_FILE)
import {
  createHash,
  createHmac,
  createPrivateKey,
  generateKeyPairSync,
  randomBytes,
  sign,
} from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const [cmd, ...args] = process.argv.slice(2);

if (cmd === 'keygen') {
  const dir = args[0];
  mkdirSync(dir, { recursive: true });
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  writeFileSync(path.join(dir, 'key.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }), {
    mode: 0o600,
  });
  const der = publicKey.export({ type: 'spki', format: 'der' });
  const key = Buffer.from(der.subarray(der.length - 32)).toString('base64');
  process.stdout.write(JSON.stringify({ keys: [{ id: 'e2e-test', key }] }));
} else if (cmd === 'manifest') {
  const [keyDir, outDir, json] = args;
  const manifest = JSON.parse(json);
  const raw = `${JSON.stringify({ schema: 1, publishedAt: new Date().toISOString(), minDockerVersion: '24.0', securityFix: false, changelog: `# ${manifest.version}`, ...manifest }, null, 2)}\n`;
  const key = createPrivateKey(readFileSync(path.join(keyDir, 'key.pem')));
  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, 'release.json'), raw);
  writeFileSync(
    path.join(outDir, 'release.json.sig'),
    `${sign(null, Buffer.from(raw), key).toString('base64')}\n`,
  );
} else if (cmd === 'api') {
  const [method, p, body = ''] = args.filter((a) => a !== '--replay');
  const replay = args.includes('--replay');
  const secret = readFileSync(process.env.UPDATER_TOKEN_FILE, 'utf8').trim();
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(16).toString('base64url');
  const canonical = [
    'v1',
    ts,
    nonce,
    method,
    p,
    createHash('sha256').update(body).digest('hex'),
  ].join('\n');
  const headers = {
    'content-type': 'application/json',
    'x-ipam-timestamp': ts,
    'x-ipam-nonce': nonce,
    'x-ipam-signature': createHmac('sha256', secret).update(canonical).digest('hex'),
  };
  const send = async () => {
    const res = await fetch(`${process.env.UPDATER_URL}${p}`, {
      method,
      headers,
      body: method === 'GET' ? undefined : body,
    });
    return { status: res.status, body: await res.json() };
  };
  const first = await send();
  const out = replay ? { first, second: await send() } : first;
  process.stdout.write(`${JSON.stringify(out)}\n`);
} else {
  console.error('unbekannter Befehl');
  process.exit(2);
}
