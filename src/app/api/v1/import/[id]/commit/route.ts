import { idParamsSchema } from '@/server/contracts/common';
import { commitImportInputSchema } from '@/server/contracts/import-export';
import { withApi } from '@/server/http';
import { importService } from '@/server/services/import';

/** Import übernehmen (ganz oder – mit `skipInvalid` – nur die fehlerfreien Zeilen) */
export const POST = withApi(
  {
    permission: ['import.addresses', 'import.prefixes'],
    params: idParamsSchema,
    body: commitImportInputSchema,
  },
  ({ actor, params, body }) => importService.commit(actor, params.id, body),
);
