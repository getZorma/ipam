/** Netz/Prefix einem Kunden zuweisen bzw. die Zuweisung entziehen (AP-10, Recht `assignment.prefix`). */
import { assignInputSchema, releaseAssignmentInputSchema } from '@/server/contracts/assignments';
import { idParamsSchema } from '@/server/contracts/common';
import { withApi } from '@/server/http';
import { assignmentService } from '@/server/services';

/** Netz einem Kunden zuweisen */
export const PUT = withApi(
  {
    permission: 'assignment.prefix',
    audience: 'staff',
    params: idParamsSchema,
    body: assignInputSchema,
  },
  ({ actor, params, body }) => assignmentService.assignPrefix(actor, params.id, body),
);

/** Netz-Zuweisung entziehen (optionaler Body `{ note }`) */
export const DELETE = withApi(
  {
    permission: 'assignment.prefix',
    audience: 'staff',
    params: idParamsSchema,
    body: releaseAssignmentInputSchema,
  },
  ({ actor, params, body }) => assignmentService.releasePrefix(actor, params.id, body),
);
