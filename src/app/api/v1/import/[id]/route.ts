import { z } from 'zod';
import { idParamsSchema } from '@/server/contracts/common';
import { IMPORT_TYPES } from '@/server/contracts/enums';
import { importOptionsSchema } from '@/server/contracts/import-export';
import { readFormData } from '@/server/csv/upload';
import { ValidationError } from '@/server/errors';
import { created, parseOrThrow, withApi } from '@/server/http';
import { importService } from '@/server/services/import';

const typeParamsSchema = z.object({ id: z.enum(IMPORT_TYPES) });
const text = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
};

/** CSV hochladen + Probelauf; [id] = addresses | prefixes (multipart: `file` + Optionen) */
export const POST = withApi(
  { permission: ['import.addresses', 'import.prefixes'], params: typeParamsSchema },
  async ({ actor, params, request }) => {
    const form = await readFormData(request);
    const file = form.get('file');
    if (!(file instanceof File)) {
      throw new ValidationError([{ path: 'file', code: 'required', message: 'Datei fehlt' }]);
    }
    const options = parseOrThrow(importOptionsSchema, {
      delimiter: text(form, 'delimiter'),
      networkId: text(form, 'networkId'),
      updateExisting: ['true', '1', 'on'].includes(text(form, 'updateExisting') ?? ''),
      reason: text(form, 'reason'),
    });
    const job = await importService.validate(
      actor,
      params.id,
      { filename: file.name, content: new Uint8Array(await file.arrayBuffer()) },
      options,
    );
    return created(job, `/api/v1/import/${job.id}`);
  },
);

/** Import-Job lesen; [id] = Job-ID */
export const GET = withApi(
  { permission: ['import.addresses', 'import.prefixes'], params: idParamsSchema },
  ({ actor, params }) => importService.get(actor, params.id),
);
