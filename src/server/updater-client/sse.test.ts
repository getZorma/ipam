import type { JournalEvent } from '@zorma-ipam/updater-contract';
import { describe, expect, it } from 'vitest';
import { jobEventStream, parseLastEventId } from './sse';

const JOB = 'upd-20261219T101500Z-ab12cd';
const event = (seq: number): JournalEvent => ({
  seq,
  ts: '2026-12-19T10:15:00.000Z',
  jobId: JOB,
  type: 'step.started',
  step: 'preflight',
});

async function read(stream: ReadableStream<Uint8Array>): Promise<string> {
  return new Response(stream).text();
}

describe('parseLastEventId', () => {
  it('liest Zahlen, alles andere ist 0', () => {
    expect(parseLastEventId('42')).toBe(42);
    expect(parseLastEventId(' 7 ')).toBe(7);
    for (const bad of [null, undefined, '', 'abc', '-1', '1e3', '99999999999']) {
      expect(parseLastEventId(bad)).toBe(0);
    }
  });
});

describe('jobEventStream', () => {
  const all = [event(1), event(2), event(3), event(4)];
  const fetchFrom = (since: number) =>
    Promise.resolve({ events: all.filter((e) => e.seq > since), lastSeq: 4, done: true });

  it('liefert Ereignisse mit id (= seq) und beendet mit „done“', async () => {
    const text = await read(jobEventStream({ since: 0, fetchEvents: fetchFrom, pollMs: 1 }));
    expect([...text.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]))).toEqual([1, 2, 3, 4]);
    expect(text).toContain('event: journal');
    expect(text).toContain('event: done');
  });

  it('Wiederaufnahme mit Last-Event-ID: nichts doppelt, nichts verloren', async () => {
    const first = await read(
      jobEventStream({
        since: 0,
        pollMs: 1,
        fetchEvents: () => Promise.resolve({ events: all.slice(0, 2), lastSeq: 2, done: true }),
      }),
    );
    const seen = [...first.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]));
    const resumed = await read(
      jobEventStream({ since: Math.max(...seen), fetchEvents: fetchFrom, pollMs: 1 }),
    );
    const rest = [...resumed.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]));
    expect([...seen, ...rest]).toEqual([1, 2, 3, 4]);
  });

  it('verwirft Ereignisse, die nicht neuer als `since` sind (Updater liefert zu viel)', async () => {
    const text = await read(
      jobEventStream({
        since: 3,
        pollMs: 1,
        fetchEvents: () => Promise.resolve({ events: all, lastSeq: 4, done: true }),
      }),
    );
    expect([...text.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]))).toEqual([4]);
  });

  it('übersteht kurze Updater-Ausfälle (Rolling Update) und meldet dauerhafte', async () => {
    let calls = 0;
    const recovering = await read(
      jobEventStream({
        since: 0,
        pollMs: 1,
        fetchEvents: async () => {
          if (++calls < 3) throw new Error('down');
          return { events: [event(1)], lastSeq: 1, done: true };
        },
      }),
    );
    expect(recovering).toContain('id: 1');

    const dead = await read(
      jobEventStream({
        since: 0,
        pollMs: 1,
        upstreamGraceMs: 5,
        fetchEvents: async () => {
          throw new Error('down');
        },
      }),
    );
    expect(dead).toContain('event: error');
  });

  it('sendet Heartbeats, solange nichts passiert, und endet nach maxDurationMs', async () => {
    const text = await read(
      jobEventStream({
        since: 0,
        pollMs: 2,
        heartbeatMs: 5,
        maxDurationMs: 40,
        fetchEvents: () => Promise.resolve({ events: [], lastSeq: 0, done: false }),
      }),
    );
    expect(text).toContain(': ping');
    expect(text).not.toContain('event: done');
  });
});
