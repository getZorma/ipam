/**
 * Alle Fach-Services an einer Stelle. Seiten, Server Actions und Route Handler importieren
 * ausschließlich von hier (oder aus der jeweiligen Datei) – nie aus `server/repo` oder `server/db`.
 *
 * Jede öffentliche Service-Funktion: `(actor, …)` → prüft Recht + Scope, schreibt Audit.
 */
import 'server-only';

export { siteService } from './site';
export { vlanService } from './vlan';
export { customerService } from './customer';
export { prefixService } from './prefix';
export { networkService } from './network';
export { addressService } from './address';
export { assignmentService } from './assignment';
export { userService } from './user';
export { auditService } from './audit';
export { searchService } from './search';
export { statsService } from './stats';
export { exportService } from './export';
export { importService } from './import';
export { vpnService } from './vpn';
export { systemStateService } from './system-state';
export { systemSettingsService } from './system-settings';
export { updateService } from './update';
