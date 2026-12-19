/** Zeilentypen der Tabellen (Drizzle `$inferSelect`/`$inferInsert`) – nur für Repo und Services. */
import type * as schema from '../db/schema';

export type SiteRow = typeof schema.sites.$inferSelect;
export type VlanRow = typeof schema.vlans.$inferSelect;
export type CustomerRow = typeof schema.customers.$inferSelect;
export type PrefixRow = typeof schema.prefixes.$inferSelect;
export type NewPrefixRow = typeof schema.prefixes.$inferInsert;
export type NetworkSettingsRow = typeof schema.networkSettings.$inferSelect;
export type NetworkGatewayRow = typeof schema.networkGateways.$inferSelect;
export type DhcpRangeRow = typeof schema.dhcpRanges.$inferSelect;
export type AddressRow = typeof schema.ipAddresses.$inferSelect;
export type NewAddressRow = typeof schema.ipAddresses.$inferInsert;
export type AssignmentHistoryRow = typeof schema.assignmentHistory.$inferSelect;
export type UserRow = typeof schema.users.$inferSelect;
export type RoleAssignmentRow = typeof schema.roleAssignments.$inferSelect;
export type AuditLogRow = typeof schema.auditLog.$inferSelect;
export type NewAuditLogRow = typeof schema.auditLog.$inferInsert;
export type SessionRow = typeof schema.sessions.$inferSelect;
export type ApiTokenRow = typeof schema.apiTokens.$inferSelect;
export type ImportJobRow = typeof schema.importJobs.$inferSelect;
export type VpnTunnelRow = typeof schema.vpnTunnels.$inferSelect;
export type VpnTransferPoolRow = typeof schema.vpnTransferPools.$inferSelect;
