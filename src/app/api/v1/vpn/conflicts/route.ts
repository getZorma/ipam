import { withApi } from '@/server/http';
import { vpnService } from '@/server/services';

/** Offene Überschneidungen */
export const GET = withApi({ permission: 'vpn.read', audience: 'staff' }, async ({ actor }) =>
  vpnService.listConflicts(actor),
);
