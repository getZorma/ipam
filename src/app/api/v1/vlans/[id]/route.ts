// Platzhalter aus AP-00 – Besitzer: AP-04 (siehe src/server/contracts/api-routes.ts).
import { notImplementedRoute } from '@/server/http/stub';

/** VLAN lesen */
export const GET = notImplementedRoute('AP-04', 'site.read');
/** VLAN ändern */
export const PATCH = notImplementedRoute('AP-04', 'vlan.write');
/** VLAN löschen (Soft-Delete) */
export const DELETE = notImplementedRoute('AP-04', 'vlan.write');
