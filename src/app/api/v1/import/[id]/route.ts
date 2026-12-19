// Platzhalter aus AP-00 – Besitzer: AP-16 (siehe src/server/contracts/api-routes.ts).
import { notImplementedRoute } from '@/server/http/stub';

/** CSV hochladen + Probelauf; [id] = addresses | prefixes */
export const POST = notImplementedRoute('AP-16', ['import.addresses', 'import.prefixes']);
/** Import-Job lesen; [id] = Job-ID */
export const GET = notImplementedRoute('AP-16', ['import.addresses', 'import.prefixes']);
