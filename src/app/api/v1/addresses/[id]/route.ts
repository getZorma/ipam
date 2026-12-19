// Platzhalter aus AP-00 – Besitzer: AP-09 (siehe src/server/contracts/api-routes.ts).
import { notImplementedRoute } from '@/server/http/stub';

/** Adresse lesen */
export const GET = notImplementedRoute('AP-09', 'address.read');
/** Adresse ändern */
export const PATCH = notImplementedRoute('AP-09', ['address.write', 'address.edit_assigned']);
/** Adresse freigeben */
export const DELETE = notImplementedRoute('AP-09', 'address.write');
