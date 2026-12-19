// Platzhalter aus AP-00 – Besitzer: AP-10 (siehe src/server/contracts/api-routes.ts).
import { notImplementedRoute } from '@/server/http/stub';

/** Einzel-IP einem Kunden zuweisen */
export const PUT = notImplementedRoute('AP-10', 'assignment.address');
/** Einzel-IP-Zuweisung entziehen */
export const DELETE = notImplementedRoute('AP-10', 'assignment.address');
