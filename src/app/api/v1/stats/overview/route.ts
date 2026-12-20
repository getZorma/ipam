import { withApi } from '@/server/http';
import { statsService } from '@/server/services';

/** Dashboard-Kennzahlen */
export const GET = withApi({ permission: 'prefix.read' }, async ({ actor }) =>
  statsService.overview(actor),
);
