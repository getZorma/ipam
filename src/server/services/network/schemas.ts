/** Body-Schemata der Netz-Routen: `version` darf statt im Body im Header `If-Match` stehen (§0.4). */
import { versionSchema } from '../../contracts/common';
import { editNetworkInputSchema } from '../../contracts/networks';

export const editNetworkBodySchema = editNetworkInputSchema.extend({
  version: versionSchema.optional(),
});
