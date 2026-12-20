import { z } from 'zod';
import { withApi } from '@/server/http';
import { updateService } from '@/server/services/update';
import { SSE_HEADERS, jobEventStream, parseLastEventId } from '@/server/updater-client/sse';

/** SSE hält die Verbindung länger offen als ein gewöhnlicher Request. */
export const maxDuration = 600;
export const dynamic = 'force-dynamic';

const params = z.object({ id: z.string().max(64) });
const query = z.object({ since: z.string().max(12).optional() });

/**
 * Job-Fortschritt als SSE. `Last-Event-ID` (bzw. `?since=`) setzt nach einem Neustart der App
 * – etwa im Rolling Update – hinter dem zuletzt gesehenen Ereignis fort.
 */
export const GET = withApi(
  { permission: 'system.update', audience: 'staff', allowToken: false, params, query },
  async ({ actor, params: { id }, query: { since }, request }) => {
    // Erste Abfrage vorab: unbekannte Job-ID bzw. fehlendes Recht ⇒ regulärer Fehler statt Stream.
    const start = parseLastEventId(request.headers.get('last-event-id') ?? since);
    await updateService.getJob(actor, id);
    const stream = jobEventStream({
      since: start,
      signal: request.signal,
      fetchEvents: (from) => updateService.jobEvents(actor, id, from),
    });
    return new Response(stream, { headers: SSE_HEADERS });
  },
);
