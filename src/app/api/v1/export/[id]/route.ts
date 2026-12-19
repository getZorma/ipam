import { z } from 'zod';
import { EXPORT_KINDS, exportQuerySchema } from '@/server/contracts/import-export';
import { withApi } from '@/server/http';
import { exportService } from '@/server/services/export';

/** `prefixes.csv` | `addresses.csv` | `customers.csv` | `assignments.csv` */
const paramsSchema = z.object({
  id: z.enum(EXPORT_KINDS.map((kind) => `${kind}.csv`) as [string, ...string[]]),
});

/** CSV-Export; [id] = prefixes.csv | addresses.csv | customers.csv | assignments.csv */
export const GET = withApi(
  { permission: 'export.csv', params: paramsSchema, query: exportQuerySchema },
  async ({ actor, params, query }) => {
    const kind = params.id.replace(/\.csv$/, '') as (typeof EXPORT_KINDS)[number];
    const { filename, stream } = await exportService.export(actor, kind, query);
    return new Response(stream, {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="${filename}"`,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    });
  },
);
