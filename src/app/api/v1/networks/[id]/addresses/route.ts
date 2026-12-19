// Platzhalter aus AP-00 – Besitzer: AP-09 (siehe src/server/contracts/api-routes.ts).
import { notImplementedRoute } from '@/server/http/stub';

/** Adressen eines Netzes (?view=table für freie Abschnitte) */
export const GET = notImplementedRoute('AP-09', 'address.read');
/** Adresse anlegen */
export const POST = notImplementedRoute('AP-09', 'address.write');
