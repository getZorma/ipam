/**
 * Server-Sent Events für den Job-Fortschritt (Plan B §3.7).
 *
 * Der Browser verbindet sich mit `EventSource` und sendet beim Wiederverbinden automatisch
 * `Last-Event-ID` (= `seq` des letzten Ereignisses). Das ist nötig, weil die App während des
 * Rolling Updates wechselt: die neue Instanz setzt ab `since` fort, ohne Ereignisse zu doppeln
 * oder zu verlieren. Die Quelle der Wahrheit ist das Journal des Updaters.
 */
import type { JobEventsResponse } from '@zorma-ipam/updater-contract';

export interface JobEventStreamOptions {
  /** Holt Ereignisse mit `seq > since`. */
  fetchEvents: (since: number) => Promise<JobEventsResponse>;
  /** Letzte beim Client angekommene `seq` (`Last-Event-ID`). */
  since: number;
  signal?: AbortSignal;
  pollMs?: number;
  heartbeatMs?: number;
  /** Nach so langer Zeit schließt der Server; der Client verbindet sich mit `Last-Event-ID` neu. */
  maxDurationMs?: number;
  /** So lange darf der Updater am Stück ausfallen, bevor der Stream mit `error` endet. */
  upstreamGraceMs?: number;
}

export const SSE_HEADERS = {
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-store, no-transform',
  connection: 'keep-alive',
  'x-accel-buffering': 'no',
} as const;

/** `Last-Event-ID` bzw. `?since=` → Zahl ≥ 0 (ungültige Werte zählen als 0). */
export function parseLastEventId(value: string | null | undefined): number {
  if (!value || !/^\d{1,9}$/.test(value.trim())) return 0;
  return Number(value.trim());
}

const frame = (parts: { id?: number; event?: string; data?: unknown; comment?: string }) => {
  let out = '';
  if (parts.comment !== undefined) out += `: ${parts.comment}\n`;
  if (parts.id !== undefined) out += `id: ${parts.id}\n`;
  if (parts.event) out += `event: ${parts.event}\n`;
  if (parts.data !== undefined) out += `data: ${JSON.stringify(parts.data)}\n`;
  return `${out}\n`;
};

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
  });

export function jobEventStream(options: JobEventStreamOptions): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const pollMs = options.pollMs ?? 1000;
  const heartbeatMs = options.heartbeatMs ?? 15_000;
  const maxDurationMs = options.maxDurationMs ?? 10 * 60_000;
  const grace = options.upstreamGraceMs ?? 90_000;

  const stop = new AbortController();
  options.signal?.addEventListener('abort', () => stop.abort(), { once: true });

  return new ReadableStream<Uint8Array>({
    cancel() {
      stop.abort();
    },
    async start(controller) {
      const send = (text: string) => {
        if (!stop.signal.aborted) controller.enqueue(encoder.encode(text));
      };
      const startedAt = Date.now();
      let since = options.since;
      let lastSent = Date.now();
      let downSince: number | null = null;
      send(`retry: 2000\n\n`);
      try {
        while (!stop.signal.aborted && Date.now() - startedAt < maxDurationMs) {
          try {
            const batch = await options.fetchEvents(since);
            downSince = null;
            for (const event of batch.events) {
              if (event.seq <= since) continue;
              send(frame({ id: event.seq, event: 'journal', data: event }));
              since = event.seq;
              lastSent = Date.now();
            }
            if (batch.done) {
              send(frame({ event: 'done', data: { lastSeq: since } }));
              break;
            }
          } catch {
            // Updater kurz weg (Neustart im Rolling Update): weiter versuchen, dann aufgeben.
            downSince ??= Date.now();
            if (Date.now() - downSince > grace) {
              send(frame({ event: 'error', data: { code: 'upstream_unavailable' } }));
              break;
            }
          }
          if (Date.now() - lastSent > heartbeatMs) {
            send(frame({ comment: 'ping' }));
            lastSent = Date.now();
          }
          await sleep(pollMs, stop.signal);
        }
      } finally {
        if (!stop.signal.aborted) controller.close();
      }
    },
  });
}
