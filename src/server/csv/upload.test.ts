import { describe, expect, it } from 'vitest';
import { PayloadTooLargeError, ValidationError } from '../errors';
import { readFormData } from './upload';

const multipart = (file: Uint8Array | string) => {
  const form = new FormData();
  form.set('file', new File([file as BlobPart], 'a.csv', { type: 'text/csv' }));
  form.set('delimiter', ';');
  return new Request('http://x.test/upload', { method: 'POST', body: form });
};

describe('readFormData', () => {
  it('liest Datei und Felder', async () => {
    const form = await readFormData(multipart('address\n10.0.0.1\n'));
    expect(form.get('delimiter')).toBe(';');
    expect(await (form.get('file') as File).text()).toContain('10.0.0.1');
  });

  it('bricht bei zu großem Upload ab (payload_too_large)', async () => {
    await expect(
      readFormData(multipart(new Uint8Array(5 * 1024 * 1024 + 200_000))),
    ).rejects.toBeInstanceOf(PayloadTooLargeError);
  });

  it('verlangt multipart/form-data', async () => {
    const request = new Request('http://x.test/upload', { method: 'POST', body: 'x' });
    await expect(readFormData(request)).rejects.toBeInstanceOf(ValidationError);
  });
});
