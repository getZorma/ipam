/**
 * Bereitschaft (AP-B5): Datenbank erreichbar, Schema kompatibel, Version. 200 nur bei
 * `status = 'ok'`, sonst 503. Gelesen vom Updater (Schritt „verify“), von `setup.sh status`
 * und vom Rolling Update. Von außen blockt der Proxy `/api/health/*`.
 */
import { publicApi } from '@/server/http';
import { checkReadiness } from '../_lib/readiness';

export const dynamic = 'force-dynamic';

export const GET = publicApi({ csrf: false }, async () => {
  const report = await checkReadiness();
  return Response.json(report, {
    status: report.status === 'ok' ? 200 : 503,
    headers: { 'cache-control': 'no-store' },
  });
});
