// Platzhalter aus AP-00 – Besitzer: AP-B4 (siehe src/server/contracts/api-routes.ts).
import { notImplementedRoute } from '@/server/http/stub';

/** Tunnel auflisten */
export const GET = notImplementedRoute('AP-B4', 'vpn.read');
/** Tunnel anlegen (Transfernetz automatisch) */
export const POST = notImplementedRoute('AP-B4', 'vpn.write');
