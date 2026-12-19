import 'server-only';
import type { CustomerService } from '../contracts/customers';
import { notImplementedService } from '../errors';

/**
 * Vertrags-Stub aus AP-00: jede Methode wirft `not implemented: AP-04`.
 * AP-04 ersetzt diese Datei durch die Implementierung (Export-Name und Typ bleiben).
 */
export const customerService: CustomerService = notImplementedService<CustomerService>(
  'AP-04',
  'customerService',
);
