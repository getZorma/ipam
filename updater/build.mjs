/**
 * Bündelt ipamctl nach dist/ipamctl.mjs.
 *
 *   IPAM_UPDATER_VERSION=1.3.0 node build.mjs          Version des Images (Release-Pipeline)
 *   IPAM_TRUSTED_KEYS_JSON='{"keys":[…]}' node build.mjs   nur für Test-Builds: eingebettete
 *                                                          Schlüssel ersetzen
 */
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';

const pkg = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'));
const define = {
  __IPAM_UPDATER_VERSION__: JSON.stringify(process.env.IPAM_UPDATER_VERSION ?? pkg.version),
};
if (process.env.IPAM_TRUSTED_KEYS_JSON) {
  JSON.parse(process.env.IPAM_TRUSTED_KEYS_JSON);
  define.__IPAM_TRUSTED_KEYS__ = JSON.stringify(process.env.IPAM_TRUSTED_KEYS_JSON);
  console.warn(
    'build.mjs: eingebettete Schlüssel durch IPAM_TRUSTED_KEYS_JSON ersetzt (Test-Build)',
  );
}

await build({
  entryPoints: [new URL('./src/bin.ts', import.meta.url).pathname],
  outfile: new URL('./dist/ipamctl.mjs', import.meta.url).pathname,
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  sourcemap: false,
  legalComments: 'linked',
  define,
  // mysql2 ist CommonJS; `require` im ESM-Bündel bereitstellen.
  banner: {
    js: "import { createRequire as __ipamCreateRequire } from 'node:module'; const require = __ipamCreateRequire(import.meta.url);",
  },
});
