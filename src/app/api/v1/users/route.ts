// Platzhalter aus AP-00 – Besitzer: AP-06 (siehe src/server/contracts/api-routes.ts).
import { notImplementedRoute } from '@/server/http/stub';

/** Benutzer auflisten */
export const GET = notImplementedRoute('AP-06', ['user.manage', 'customer_user.manage']);
/** Benutzer anlegen/einladen */
export const POST = notImplementedRoute('AP-06', ['user.manage', 'customer_user.manage']);
