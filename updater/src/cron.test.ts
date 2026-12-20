import { describe, expect, it } from 'vitest';
import { nextRun, parseCron } from './cron';

const at = (iso: string) => new Date(iso);

describe('cron', () => {
  it('täglich 02:00 UTC', () => {
    const s = parseCron('0 2 * * *');
    expect(nextRun(s, at('2026-12-19T01:59:30Z')).toISOString()).toBe('2026-12-19T02:00:00.000Z');
    expect(nextRun(s, at('2026-12-19T02:00:00Z')).toISOString()).toBe('2026-12-20T02:00:00.000Z');
  });

  it('Schritte, Listen, Bereiche und Wochentage', () => {
    expect(nextRun(parseCron('*/15 * * * *'), at('2026-12-19T10:07:00Z')).toISOString()).toBe(
      '2026-12-19T10:15:00.000Z',
    );
    expect(nextRun(parseCron('30 1,13 * * *'), at('2026-12-19T02:00:00Z')).toISOString()).toBe(
      '2026-12-19T13:30:00.000Z',
    );
    // 2026-12-19 ist ein Samstag → nächster Montag 21.12.
    expect(nextRun(parseCron('0 3 * * 1-5'), at('2026-12-19T04:00:00Z')).toISOString()).toBe(
      '2026-12-21T03:00:00.000Z',
    );
    expect(nextRun(parseCron('0 0 * * 7'), at('2026-12-19T04:00:00Z')).toISOString()).toBe(
      '2026-12-20T00:00:00.000Z',
    );
    expect(nextRun(parseCron('0 4 1 * *'), at('2026-12-19T04:00:00Z')).toISOString()).toBe(
      '2027-01-01T04:00:00.000Z',
    );
  });

  it('lehnt ungültige Ausdrücke ab', () => {
    for (const bad of [
      '',
      '* * * *',
      '61 * * * *',
      '* 24 * * *',
      'a b c d e',
      '*/0 * * * *',
      '5-1 * * * *',
    ]) {
      expect(() => parseCron(bad)).toThrow();
    }
    expect(() => nextRun(parseCron('0 0 31 2 *'), at('2026-12-19T00:00:00Z'))).toThrow();
  });
});
