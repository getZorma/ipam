// Platzhalter aus AP-00 – Besitzer: AP-04 (siehe src/server/contracts/api-routes.ts).
import { notImplementedRoute } from '@/server/http/stub';

/** Kunde lesen */
export const GET = notImplementedRoute('AP-04', 'customer.read');
/** Kunde ändern */
export const PATCH = notImplementedRoute('AP-04', 'customer.write');
/** Kunde löschen (Soft-Delete) */
export const DELETE = notImplementedRoute('AP-04', 'customer.delete');
