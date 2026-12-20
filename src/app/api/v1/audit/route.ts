/** Audit-Log durchsuchen (AP-03, Recht `audit.read`, nur Betreiber). */
import { auditQuerySchema } from '@/server/contracts/audit';
import { withApi } from '@/server/http';
import { auditService } from '@/server/services';

export const GET = withApi(
  { permission: 'audit.read', audience: 'staff', query: auditQuerySchema },
  ({ actor, query }) => auditService.search(actor, query),
);
