// Platzhalter aus AP-00 – Besitzer: AP-04 (siehe src/server/contracts/api-routes.ts).
import { notImplementedRoute } from '@/server/http/stub';

/** Standort lesen */
export const GET = notImplementedRoute('AP-04', 'site.read');
/** Standort ändern */
export const PATCH = notImplementedRoute('AP-04', 'site.write');
/** Standort löschen (Soft-Delete) */
export const DELETE = notImplementedRoute('AP-04', 'site.write');
