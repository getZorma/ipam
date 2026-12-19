// Platzhalter aus AP-00 – Besitzer: AP-06 (siehe src/server/contracts/api-routes.ts).
import { notImplementedRoute } from '@/server/http/stub';

/** Benutzer lesen */
export const GET = notImplementedRoute('AP-06', ['user.manage', 'customer_user.manage']);
/** Benutzer ändern */
export const PATCH = notImplementedRoute('AP-06', ['user.manage', 'customer_user.manage']);
/** Benutzer löschen */
export const DELETE = notImplementedRoute('AP-06', ['user.manage', 'customer_user.manage']);
