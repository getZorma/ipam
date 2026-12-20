/** Verlauf eines Netzes (inkl. Prefix-Einträge) (AP-03, Recht `history.read`; nicht sichtbar ⇒ 404). */
import { idParamsSchema, pageQuerySchema } from '@/server/contracts/common';
import { withApi } from '@/server/http';
import { auditService } from '@/server/services';

export const GET = withApi(
  { permission: 'history.read', params: idParamsSchema, query: pageQuerySchema },
  ({ actor, params, query }) => auditService.history(actor, 'network', params.id, query),
);
