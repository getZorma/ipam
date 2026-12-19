// Platzhalter aus AP-00 – Besitzer: AP-B4 (siehe src/server/contracts/api-routes.ts).
import { notImplementedRoute } from '@/server/http/stub';

/** Tunnel lesen */
export const GET = notImplementedRoute('AP-B4', 'vpn.read');
/** Tunnel ändern */
export const PUT = notImplementedRoute('AP-B4', 'vpn.write');
/** Tunnel löschen */
export const DELETE = notImplementedRoute('AP-B4', 'vpn.write');
