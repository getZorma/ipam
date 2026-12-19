/** Zuweisungen eines Kunden (AP-10). Kundenakteure: nur eigene Mandanten, sonst 404. */
import { z } from 'zod';
import { customerAssignmentQuerySchema } from '@/server/contracts/assignments';
import { idParamsSchema } from '@/server/contracts/common';
import { withApi } from '@/server/http';
import { assignmentService } from '@/server/services';

/**
 * `active=false` muss „nur beendete“ bedeuten – `z.coerce.boolean()` aus dem Vertrag wertet
 * jeden nicht leeren String als `true`. Bis zur Vertragsänderung hier mit `z.stringbool()`.
 */
const querySchema = customerAssignmentQuerySchema.extend({
  active: z.stringbool().optional(),
});

export const GET = withApi(
  { permission: 'customer.read', params: idParamsSchema, query: querySchema },
  ({ actor, params, query }) => assignmentService.listForCustomer(actor, params.id, query),
);
