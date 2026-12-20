/**
 * Liveness (AP-B5): Der Prozess läuft und beantwortet Anfragen. Bewusst ohne Datenbank,
 * Anmeldung und Sitzung – der Container-Healthcheck (`scripts/healthcheck.mjs`) und Swarm
 * stützen sich darauf. Von außen blockt der Proxy `/api/health/*`.
 */
import { publicApi } from '@/server/http';
import type { HealthLive } from '@/server/contracts/system';

export const dynamic = 'force-dynamic';

export const GET = publicApi({ csrf: false }, async (): Promise<HealthLive> => ({ status: 'ok' }));
