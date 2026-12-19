/**
 * ipamctl – Einstiegspunkt (Skelett aus AP-00; Implementierung: AP-B6).
 *
 * Eine Implementierung der Update-Logik für beide Auslöser (Web-Updater und setup.sh).
 * CLI-Vertrag: docs/contracts/ipamctl.md · Schemata: @zorma-ipam/updater-contract
 */
import { parseArgs } from 'node:util';
import { IPAMCTL_COMMANDS, IPAMCTL_EXIT, type IpamctlCommand } from '@zorma-ipam/updater-contract';

export const UPDATER_VERSION = '0.1.0';

function usage(): string {
  return [
    'Aufruf: ipamctl <befehl> [optionen]',
    '',
    `Befehle: ${IPAMCTL_COMMANDS.join(', ')}`,
    'Siehe docs/contracts/ipamctl.md',
  ].join('\n');
}

export async function main(argv: string[]): Promise<number> {
  const { positionals } = parseArgs({ args: argv, allowPositionals: true, strict: false });
  const command = positionals[0] as IpamctlCommand | undefined;

  if (!command || !(IPAMCTL_COMMANDS as readonly string[]).includes(command)) {
    console.error(usage());
    return IPAMCTL_EXIT.USAGE;
  }
  if (command === 'version') {
    console.log(UPDATER_VERSION);
    return IPAMCTL_EXIT.OK;
  }
  console.error(`not implemented: AP-B6 (ipamctl ${command})`);
  return IPAMCTL_EXIT.ERROR;
}

// Nur beim direkten Aufruf ausführen (nicht beim Import in Tests).
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  process.exit(await main(process.argv.slice(2)));
}
