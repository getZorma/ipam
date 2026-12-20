/** Einzel-IP einem Kunden zuweisen bzw. die Zuweisung entziehen (AP-10, Recht `assignment.address`). */
import { assignInputSchema, releaseAssignmentInputSchema } from '@/server/contracts/assignments';
import { idParamsSchema } from '@/server/contracts/common';
import { withApi } from '@/server/http';
import { assignmentService } from '@/server/services';

/** Einzel-IP einem Kunden zuweisen */
export const PUT = withApi(
  {
    permission: 'assignment.address',
    audience: 'staff',
    params: idParamsSchema,
    body: assignInputSchema,
  },
  ({ actor, params, body }) => assignmentService.assignAddress(actor, params.id, body),
);

/** Einzel-IP-Zuweisung entziehen (optionaler Body `{ note }`) */
export const DELETE = withApi(
  {
    permission: 'assignment.address',
    audience: 'staff',
    params: idParamsSchema,
    body: releaseAssignmentInputSchema,
  },
  ({ actor, params, body }) => assignmentService.releaseAddress(actor, params.id, body),
);
