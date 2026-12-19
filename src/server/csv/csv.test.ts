import { describe, expect, it } from 'vitest';
import { IMPORT_MAX_ROWS } from '../contracts/import-export';
import { PayloadTooLargeError, ValidationError } from '../errors';
import { neutralizeCell, parseCsv, serializeCsv } from './index';

describe('CSV-Injection-Schutz', () => {
  it.each(['=1+1', '+49 30', '-2', '@SUM(A1)', '\t=x', '\r=x'])('entschärft %j', (value) => {
    expect(neutralizeCell(value)).toBe(`'${value}`);
  });

  it.each(['10.0.0.1', 'host-1', 'a=b', '', "'=ok"])('lässt %j unverändert', (value) => {
    expect(neutralizeCell(value)).toBe(value);
  });

  it('entschärft jede Zelle der Ausgabe, auch in Anführungszeichen', () => {
    const out = serializeCsv([['=cmd|calc', 'x;y', '@evil', 'ok']], { delimiter: ';' });
    expect(out).toBe(`'=cmd|calc;"x;y";'@evil;ok\r\n`);
  });
});

describe('serializeCsv', () => {
  it('schreibt BOM nur auf Wunsch, CRLF und das gewählte Trennzeichen', () => {
    expect(serializeCsv([['a', 'b']], { delimiter: ',', bom: true })).toBe('﻿a,b\r\n');
    expect(serializeCsv([['a', 'b']], { delimiter: ';' })).toBe('a;b\r\n');
  });

  it('maskiert Anführungszeichen und Zeilenumbrüche', () => {
    expect(serializeCsv([['say "hi"', 'a\nb', null, 5, true]], { delimiter: ';' })).toBe(
      '"say ""hi""";"a\nb";;5;true\r\n',
    );
  });
});

describe('parseCsv', () => {
  const bytes = (text: string) => new TextEncoder().encode(text);

  it('liest BOM, Kopfzeile (normalisiert) und Zeilen mit Nummer', () => {
    const parsed = parseCsv(
      bytes('﻿Address; Host-Name\r\n10.0.0.1;a\r\n\r\n10.0.0.2;"b;c"\r\n'),
      ';',
    );
    expect(parsed.headers).toEqual(['address', 'host_name']);
    expect(parsed.rows).toEqual([
      { line: 1, values: { address: '10.0.0.1', host_name: 'a' } },
      { line: 2, values: { address: '10.0.0.2', host_name: 'b;c' } },
    ]);
  });

  it('lehnt falsche Spaltenzahl und doppelte Kopfspalten ab', () => {
    expect(() => parseCsv(bytes('a;b\n1\n'), ';')).toThrow(ValidationError);
    expect(() => parseCsv(bytes('a;a\n1;2\n'), ';')).toThrow(ValidationError);
  });

  it('begrenzt Zeilen und Bytes (payload_too_large)', () => {
    const many = `a\n${'x\n'.repeat(IMPORT_MAX_ROWS + 1)}`;
    expect(() => parseCsv(bytes(many), ',')).toThrow(PayloadTooLargeError);
    expect(() => parseCsv(new Uint8Array(5 * 1024 * 1024 + 1), ',')).toThrow(PayloadTooLargeError);
    expect(parseCsv(bytes(`a\n${'x\n'.repeat(IMPORT_MAX_ROWS)}`), ',').rows).toHaveLength(
      IMPORT_MAX_ROWS,
    );
  });
});
