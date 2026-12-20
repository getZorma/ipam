/**
 * Multipart-Upload lesen (AP-16): bricht ab, sobald mehr als {@link IMPORT_MAX_BYTES} plus
 * Multipart-Overhead ankommen (`payload_too_large`), statt den ganzen Body zu puffern.
 */
import { IMPORT_MAX_BYTES } from '../contracts/import-export';
import { PayloadTooLargeError, ValidationError } from '../errors';

const OVERHEAD_BYTES = 64 * 1024;

export async function readFormData(request: Request): Promise<FormData> {
  const limit = IMPORT_MAX_BYTES + OVERHEAD_BYTES;
  const declared = Number(request.headers.get('content-length') ?? 0);
  if (declared > limit) throw new PayloadTooLargeError({ details: { maxBytes: IMPORT_MAX_BYTES } });
  const contentType = request.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().startsWith('multipart/form-data') || !request.body) {
    throw new ValidationError([
      { path: 'file', code: 'multipart_required', message: 'multipart/form-data erwartet' },
    ]);
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = request.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new PayloadTooLargeError({ details: { maxBytes: IMPORT_MAX_BYTES } });
    }
    chunks.push(value);
  }
  try {
    return await new Response(Buffer.concat(chunks), {
      headers: { 'content-type': contentType },
    }).formData();
  } catch {
    throw new ValidationError([
      { path: 'file', code: 'invalid_multipart', message: 'Upload nicht lesbar' },
    ]);
  }
}
