/** Zuweisungen eines Kunden (AP-10). Kundenakteure: nur eigene Mandanten, sonst 404. */
import { customerAssignmentQuerySchema } from '@/server/contracts/assignments';
import { idParamsSchema } from '@/server/contracts/common';
import { withApi } from '@/server/http';
import { assignmentService } from '@/server/services';

export const GET = withApi(
  { permission: 'customer.read', params: idParamsSchema, query: customerAssignmentQuerySchema },
  ({ actor, params, query }) => assignmentService.listForCustomer(actor, params.id, query),
);
