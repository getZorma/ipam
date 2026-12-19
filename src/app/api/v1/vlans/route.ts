// Platzhalter aus AP-00 – Besitzer: AP-04 (siehe src/server/contracts/api-routes.ts).
import { notImplementedRoute } from '@/server/http/stub';

/** VLANs auflisten */
export const GET = notImplementedRoute('AP-04', 'site.read');
/** VLAN anlegen */
export const POST = notImplementedRoute('AP-04', 'vlan.write');
