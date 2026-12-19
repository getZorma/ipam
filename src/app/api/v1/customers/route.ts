// Platzhalter aus AP-00 – Besitzer: AP-04 (siehe src/server/contracts/api-routes.ts).
import { notImplementedRoute } from '@/server/http/stub';

/** Kunden auflisten */
export const GET = notImplementedRoute('AP-04', 'customer.read');
/** Kunde anlegen */
export const POST = notImplementedRoute('AP-04', 'customer.write');
