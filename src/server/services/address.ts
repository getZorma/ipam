import 'server-only';
import type { AddressService } from '../contracts/addresses';
import { notImplementedService } from '../errors';

/**
 * Vertrags-Stub aus AP-00: jede Methode wirft `not implemented: AP-09`.
 * AP-09 ersetzt diese Datei durch die Implementierung (Export-Name und Typ bleiben).
 */
export const addressService: AddressService = notImplementedService<AddressService>(
  'AP-09',
  'addressService',
);
