/** „Wem gehörte Adresse X am Datum Y?“ (AP-10, Recht `audit.read`, nur Betreiber). */
import { assignmentHistoryQuerySchema } from '@/server/contracts/assignments';
import { withApi } from '@/server/http';
import { assignmentService } from '@/server/services';

export const GET = withApi(
  { permission: 'audit.read', audience: 'staff', query: assignmentHistoryQuerySchema },
  ({ actor, query }) => assignmentService.history(actor, query),
);
