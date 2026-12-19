/**
 * Wertelisten der ENUM-Spalten. Einzige Quelle – Verträge (`src/server/contracts`) und
 * Rechte (`src/server/authz`) leiten ihre Typen hiervon ab. Diese Datei ist frei von
 * Server-Abhängigkeiten und darf auch im Client importiert werden.
 */
export const IP_FAMILIES = [4, 6] as const;

export const CUSTOMER_STATUSES = ['active', 'suspended'] as const;

export const PREFIX_KINDS = ['container', 'network'] as const;
export const PREFIX_STATUSES = ['active', 'reserved', 'deprecated'] as const;
/** `transfer` = VPN-Transfernetz (Gesamtplan §3). */
export const PREFIX_ROLES = ['standard', 'transfer'] as const;

export const DHCP_MODES = ['none', 'server', 'relay'] as const;
export const GATEWAY_ROLES = [
  'primary',
  'secondary',
  'vrrp_vip',
  'hsrp_vip',
  'fhrp_member',
  'anycast',
] as const;

/** Gespeicherte Adress-Status; „frei“ wird nie gespeichert (A §0). */
export const ADDRESS_STATUSES = ['reserved', 'assigned', 'dhcp', 'gateway'] as const;

export const ASSIGNMENT_TARGET_TYPES = ['prefix', 'address'] as const;

export const USER_TYPES = ['staff', 'customer'] as const;
export const USER_STATUSES = ['invited', 'active', 'disabled'] as const;

export const ROLES = [
  'superadmin',
  'netadmin',
  'operator',
  'readonly',
  'customer_admin',
  'customer_user',
] as const;
export const SCOPE_TYPES = ['global', 'site', 'customer'] as const;
export const ROLE_SOURCES = ['manual', 'entra_group', 'entra_app_role'] as const;

export const AUDIT_ACTOR_TYPES = ['user', 'token', 'system'] as const;
export const AUTH_METHODS = ['password', 'entra', 'api_token', 'system'] as const;
export const SESSION_AUTH_METHODS = ['password', 'entra'] as const;
export const SESSION_STAGES = ['mfa_pending', 'active'] as const;

export const USER_TOKEN_TYPES = ['invite', 'password_reset', 'email_change'] as const;
export const IDENTITY_PROVIDERS = ['entra'] as const;
export const AUTH_PROVIDER_TYPES = ['entra'] as const;
export const ENTRA_CLAIM_TYPES = ['app_role', 'group'] as const;

export const IMPORT_TYPES = ['addresses', 'prefixes'] as const;
export const IMPORT_STATUSES = ['validated', 'committed', 'failed', 'expired'] as const;

export const VPN_TUNNEL_TYPES = ['wireguard', 'ipsec_ikev2', 'openvpn', 'gre', 'other'] as const;
export const VPN_TUNNEL_STATUSES = ['planned', 'active', 'disabled', 'decommissioned'] as const;
export const VPN_ROUTING_MODES = ['static', 'bgp', 'ospf'] as const;
export const VPN_SIDES = ['a', 'b'] as const;
export const VPN_ROUTE_DIRECTIONS = ['a_to_b', 'b_to_a'] as const;
export const VPN_ROUTE_KINDS = ['site_prefix', 'custom'] as const;

export type IpFamily = (typeof IP_FAMILIES)[number];
export type CustomerStatus = (typeof CUSTOMER_STATUSES)[number];
export type PrefixKind = (typeof PREFIX_KINDS)[number];
export type PrefixStatus = (typeof PREFIX_STATUSES)[number];
export type PrefixRole = (typeof PREFIX_ROLES)[number];
export type DhcpMode = (typeof DHCP_MODES)[number];
export type GatewayRole = (typeof GATEWAY_ROLES)[number];
export type AddressStatus = (typeof ADDRESS_STATUSES)[number];
export type AssignmentTargetType = (typeof ASSIGNMENT_TARGET_TYPES)[number];
export type UserType = (typeof USER_TYPES)[number];
export type UserStatus = (typeof USER_STATUSES)[number];
export type Role = (typeof ROLES)[number];
export type ScopeType = (typeof SCOPE_TYPES)[number];
export type RoleSource = (typeof ROLE_SOURCES)[number];
export type AuditActorType = (typeof AUDIT_ACTOR_TYPES)[number];
export type AuthMethod = (typeof AUTH_METHODS)[number];
export type SessionAuthMethod = (typeof SESSION_AUTH_METHODS)[number];
export type SessionStage = (typeof SESSION_STAGES)[number];
export type UserTokenType = (typeof USER_TOKEN_TYPES)[number];
export type IdentityProvider = (typeof IDENTITY_PROVIDERS)[number];
export type AuthProviderType = (typeof AUTH_PROVIDER_TYPES)[number];
export type EntraClaimType = (typeof ENTRA_CLAIM_TYPES)[number];
export type ImportType = (typeof IMPORT_TYPES)[number];
export type ImportStatus = (typeof IMPORT_STATUSES)[number];
export type VpnTunnelType = (typeof VPN_TUNNEL_TYPES)[number];
export type VpnTunnelStatus = (typeof VPN_TUNNEL_STATUSES)[number];
export type VpnRoutingMode = (typeof VPN_ROUTING_MODES)[number];
export type VpnSide = (typeof VPN_SIDES)[number];
export type VpnRouteDirection = (typeof VPN_ROUTE_DIRECTIONS)[number];
export type VpnRouteKind = (typeof VPN_ROUTE_KINDS)[number];
