/**
 * Naht zwischen Prefix- und Netz-Service: `prefixService.allocate()` sucht den freien Block
 * unter Adressraum-Sperre und legt das Netz in derselben Transaktion an.
 *
 * Platzhalter aus AP-07 – AP-08 ersetzt den Inhalt (Export-Namen und Typen bleiben).
 */
import 'server-only';
import type { Actor } from '../../authz/types';
import type { CreateNetworkInput, NetworkStaffDto } from '../../contracts/networks';
import type { Tx } from '../../db/tx';
import { NotImplementedError } from '../../errors';

/** Prüfungen vor der Transaktion: Eingabe, Grobrechte, Begründung und Re-Auth bei Gateways. */
export function prepareCreateNetwork(_actor: Actor, _input: unknown): CreateNetworkInput {
  throw new NotImplementedError('AP-08', 'networkService.createNetwork');
}

/** Legt das Netz innerhalb einer Transaktion an, die den Adressraum bereits gesperrt hat. */
export async function createNetworkInTx(
  _tx: Tx,
  _actor: Actor,
  _input: CreateNetworkInput,
): Promise<NetworkStaffDto> {
  throw new NotImplementedError('AP-08', 'networkService.createNetwork');
}
