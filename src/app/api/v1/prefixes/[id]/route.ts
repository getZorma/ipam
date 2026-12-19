// Platzhalter aus AP-00 – Besitzer: AP-07 (siehe src/server/contracts/api-routes.ts).
import { notImplementedRoute } from '@/server/http/stub';

/** Prefix lesen */
export const GET = notImplementedRoute('AP-07', 'prefix.read');
/** Container-Metadaten ändern */
export const PATCH = notImplementedRoute('AP-07', 'prefix.write');
/** Prefix löschen (Papierkorb) */
export const DELETE = notImplementedRoute('AP-07', 'prefix.write');
