// AP-08 – Netz mit Einstellungen, Gateways und DHCP-Bereichen lesen.
import { idParamsSchema } from '@/server/contracts/common';
import { withApi } from '@/server/http/wrappers';
import { networkService } from '@/server/services/network';

/** Netz mit Einstellungen, Gateways, DHCP-Bereichen */
export const GET = withApi(
  { permission: 'network.read', params: idParamsSchema },
  ({ actor, params }) => networkService.get(actor, params.id),
);
