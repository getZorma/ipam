CREATE TABLE `address_spaces` (
	`family` tinyint unsigned NOT NULL,
	`name` varchar(32) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `address_spaces_family` PRIMARY KEY(`family`),
	CONSTRAINT `address_spaces_family_chk` CHECK(`address_spaces`.`family` IN (4, 6))
);
--> statement-breakpoint
CREATE TABLE `customers` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`customer_no` varchar(32) NOT NULL,
	`name` varchar(200) NOT NULL,
	`status` enum('active','suspended') NOT NULL DEFAULT 'active',
	`contact_email` varchar(254),
	`require_2fa` boolean NOT NULL DEFAULT false,
	`internal_note` text,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`created_by` bigint unsigned,
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_by` bigint unsigned,
	`deleted_at` datetime(3),
	`deleted_by` bigint unsigned,
	`live` tinyint GENERATED ALWAYS AS ((IF(`deleted_at` IS NULL, 1, NULL))) STORED,
	CONSTRAINT `customers_id` PRIMARY KEY(`id`),
	CONSTRAINT `customers_no_live_uq` UNIQUE(`customer_no`,`live`)
);
--> statement-breakpoint
CREATE TABLE `sites` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`code` varchar(16) NOT NULL,
	`name` varchar(100) NOT NULL,
	`street` varchar(200),
	`zip` varchar(16),
	`city` varchar(100),
	`country` varchar(2),
	`description` varchar(500),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`created_by` bigint unsigned,
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_by` bigint unsigned,
	`deleted_at` datetime(3),
	`deleted_by` bigint unsigned,
	`live` tinyint GENERATED ALWAYS AS ((IF(`deleted_at` IS NULL, 1, NULL))) STORED,
	CONSTRAINT `sites_id` PRIMARY KEY(`id`),
	CONSTRAINT `sites_code_live_uq` UNIQUE(`code`,`live`)
);
--> statement-breakpoint
CREATE TABLE `vlans` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`site_id` bigint unsigned NOT NULL,
	`vid` smallint unsigned NOT NULL,
	`name` varchar(100) NOT NULL,
	`description` varchar(500),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`created_by` bigint unsigned,
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_by` bigint unsigned,
	`deleted_at` datetime(3),
	`deleted_by` bigint unsigned,
	`live` tinyint GENERATED ALWAYS AS ((IF(`deleted_at` IS NULL, 1, NULL))) STORED,
	CONSTRAINT `vlans_id` PRIMARY KEY(`id`),
	CONSTRAINT `vlans_site_vid_live_uq` UNIQUE(`site_id`,`vid`,`live`),
	CONSTRAINT `vlans_vid_chk` CHECK(`vlans`.`vid` BETWEEN 1 AND 4094)
);
--> statement-breakpoint
CREATE TABLE `assignment_history` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`customer_id` bigint unsigned NOT NULL,
	`target_type` enum('prefix','address') NOT NULL,
	`family` tinyint unsigned NOT NULL,
	`ip_start` binary(16) NOT NULL,
	`ip_end` binary(16) NOT NULL,
	`range_text` varchar(43) NOT NULL,
	`prefix_id` bigint unsigned,
	`ip_address_id` bigint unsigned,
	`assigned_at` datetime(3) NOT NULL,
	`assigned_by` bigint unsigned,
	`released_at` datetime(3),
	`released_by` bigint unsigned,
	`note` varchar(500),
	CONSTRAINT `assignment_history_id` PRIMARY KEY(`id`),
	CONSTRAINT `assignment_history_range_chk` CHECK(`assignment_history`.`ip_start` <= `assignment_history`.`ip_end`)
);
--> statement-breakpoint
CREATE TABLE `dhcp_ranges` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`prefix_id` bigint unsigned NOT NULL,
	`family` tinyint unsigned NOT NULL,
	`ip_start` binary(16) NOT NULL,
	`ip_end` binary(16) NOT NULL,
	`start_text` varchar(39) NOT NULL,
	`end_text` varchar(39) NOT NULL,
	`description` varchar(255),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`created_by` bigint unsigned,
	CONSTRAINT `dhcp_ranges_id` PRIMARY KEY(`id`),
	CONSTRAINT `dhcp_ranges_range_chk` CHECK(`dhcp_ranges`.`ip_start` <= `dhcp_ranges`.`ip_end`)
);
--> statement-breakpoint
CREATE TABLE `ip_addresses` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`family` tinyint unsigned NOT NULL,
	`address` binary(16) NOT NULL,
	`address_text` varchar(39) NOT NULL,
	`prefix_id` bigint unsigned NOT NULL,
	`status` enum('reserved','assigned','dhcp','gateway') NOT NULL,
	`hostname` varchar(255),
	`description` varchar(500),
	`mac` char(17),
	`customer_id` bigint unsigned,
	`staff_locked` boolean NOT NULL DEFAULT false,
	`internal_note` text,
	`version` int NOT NULL DEFAULT 1,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`created_by` bigint unsigned,
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_by` bigint unsigned,
	CONSTRAINT `ip_addresses_id` PRIMARY KEY(`id`),
	CONSTRAINT `ip_addresses_addr_uq` UNIQUE(`family`,`address`),
	CONSTRAINT `ip_addresses_family_chk` CHECK(`ip_addresses`.`family` IN (4, 6)),
	CONSTRAINT `ip_addresses_v4_pad_chk` CHECK(`ip_addresses`.`family` = 6 OR LEFT(`ip_addresses`.`address`, 12) = x'000000000000000000000000')
);
--> statement-breakpoint
CREATE TABLE `network_dns_servers` (
	`prefix_id` bigint unsigned NOT NULL,
	`sort` smallint unsigned NOT NULL,
	`address` varchar(45) NOT NULL,
	CONSTRAINT `network_dns_servers_prefix_id_sort_pk` PRIMARY KEY(`prefix_id`,`sort`)
);
--> statement-breakpoint
CREATE TABLE `network_gateways` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`prefix_id` bigint unsigned NOT NULL,
	`ip_address_id` bigint unsigned NOT NULL,
	`role` enum('primary','secondary','vrrp_vip','hsrp_vip','fhrp_member','anycast') NOT NULL,
	`group_no` smallint unsigned,
	`priority` smallint unsigned,
	`device` varchar(100),
	`is_default_route` boolean NOT NULL DEFAULT false,
	`sort` smallint unsigned NOT NULL DEFAULT 0,
	`note` varchar(255),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`created_by` bigint unsigned,
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_by` bigint unsigned,
	CONSTRAINT `network_gateways_id` PRIMARY KEY(`id`),
	CONSTRAINT `network_gateways_ip_uq` UNIQUE(`ip_address_id`)
);
--> statement-breakpoint
CREATE TABLE `network_settings` (
	`prefix_id` bigint unsigned NOT NULL,
	`vlan_id` bigint unsigned,
	`dns_domain` varchar(255),
	`dhcp_mode` enum('none','server','relay') NOT NULL DEFAULT 'none',
	`dhcp_note` varchar(255),
	`version` int NOT NULL DEFAULT 1,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`created_by` bigint unsigned,
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_by` bigint unsigned,
	CONSTRAINT `network_settings_prefix_id` PRIMARY KEY(`prefix_id`)
);
--> statement-breakpoint
CREATE TABLE `prefixes` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`family` tinyint unsigned NOT NULL,
	`ip_start` binary(16) NOT NULL,
	`ip_end` binary(16) NOT NULL,
	`prefix_len` tinyint unsigned NOT NULL,
	`cidr` varchar(43) NOT NULL,
	`kind` enum('container','network') NOT NULL,
	`role` enum('standard','transfer') NOT NULL DEFAULT 'standard',
	`parent_id` bigint unsigned,
	`site_id` bigint unsigned,
	`name` varchar(100),
	`description` varchar(500),
	`status` enum('active','reserved','deprecated') NOT NULL DEFAULT 'active',
	`customer_id` bigint unsigned,
	`effective_customer_id` bigint unsigned,
	`internal_note` text,
	`version` int NOT NULL DEFAULT 1,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`created_by` bigint unsigned,
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_by` bigint unsigned,
	`deleted_at` datetime(3),
	`deleted_by` bigint unsigned,
	`live` tinyint GENERATED ALWAYS AS ((IF(`deleted_at` IS NULL, 1, NULL))) STORED,
	CONSTRAINT `prefixes_id` PRIMARY KEY(`id`),
	CONSTRAINT `prefixes_range_live_uq` UNIQUE(`family`,`ip_start`,`prefix_len`,`live`),
	CONSTRAINT `prefixes_family_chk` CHECK(`prefixes`.`family` IN (4, 6)),
	CONSTRAINT `prefixes_range_chk` CHECK(`prefixes`.`ip_start` <= `prefixes`.`ip_end`),
	CONSTRAINT `prefixes_len_chk` CHECK((`prefixes`.`family` = 4 AND `prefixes`.`prefix_len` <= 32) OR (`prefixes`.`family` = 6 AND `prefixes`.`prefix_len` <= 128)),
	CONSTRAINT `prefixes_v4_pad_chk` CHECK(`prefixes`.`family` = 6 OR (LEFT(`prefixes`.`ip_start`, 12) = x'000000000000000000000000' AND LEFT(`prefixes`.`ip_end`, 12) = x'000000000000000000000000'))
);
--> statement-breakpoint
CREATE TABLE `role_assignments` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`user_id` bigint unsigned NOT NULL,
	`role` enum('superadmin','netadmin','operator','readonly','customer_admin','customer_user') NOT NULL,
	`scope_type` enum('global','site','customer') NOT NULL,
	`site_id` bigint unsigned,
	`customer_id` bigint unsigned,
	`source` enum('manual','entra_group','entra_app_role') NOT NULL DEFAULT 'manual',
	`scope_key` bigint unsigned GENERATED ALWAYS AS ((COALESCE(`site_id`, `customer_id`, 0))) STORED,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`created_by` bigint unsigned,
	CONSTRAINT `role_assignments_id` PRIMARY KEY(`id`),
	CONSTRAINT `role_assignments_uq` UNIQUE(`user_id`,`role`,`scope_type`,`scope_key`),
	CONSTRAINT `role_assignments_scope_chk` CHECK((`role_assignments`.`scope_type` = 'global' AND `role_assignments`.`site_id` IS NULL AND `role_assignments`.`customer_id` IS NULL) OR (`role_assignments`.`scope_type` = 'site' AND `role_assignments`.`site_id` IS NOT NULL AND `role_assignments`.`customer_id` IS NULL) OR (`role_assignments`.`scope_type` = 'customer' AND `role_assignments`.`customer_id` IS NOT NULL AND `role_assignments`.`site_id` IS NULL)),
	CONSTRAINT `role_assignments_role_scope_chk` CHECK((`role_assignments`.`role` = 'superadmin' AND `role_assignments`.`scope_type` = 'global') OR (`role_assignments`.`role` IN ('netadmin', 'operator') AND `role_assignments`.`scope_type` IN ('global', 'site')) OR `role_assignments`.`role` = 'readonly' OR (`role_assignments`.`role` IN ('customer_admin', 'customer_user') AND `role_assignments`.`scope_type` = 'customer'))
);
--> statement-breakpoint
CREATE TABLE `users` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`type` enum('staff','customer') NOT NULL,
	`customer_id` bigint unsigned,
	`username` varchar(64),
	`email` varchar(254) NOT NULL,
	`display_name` varchar(200) NOT NULL,
	`locale` varchar(8) NOT NULL DEFAULT 'de',
	`status` enum('invited','active','disabled') NOT NULL DEFAULT 'invited',
	`password_hash` varchar(255),
	`password_changed_at` datetime(3),
	`must_change_password` boolean NOT NULL DEFAULT false,
	`entra_link_pending` boolean NOT NULL DEFAULT false,
	`last_login_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`created_by` bigint unsigned,
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_by` bigint unsigned,
	`deleted_at` datetime(3),
	`deleted_by` bigint unsigned,
	`live` tinyint GENERATED ALWAYS AS ((IF(`deleted_at` IS NULL, 1, NULL))) STORED,
	CONSTRAINT `users_id` PRIMARY KEY(`id`),
	CONSTRAINT `users_email_live_uq` UNIQUE(`email`,`live`),
	CONSTRAINT `users_username_live_uq` UNIQUE(`username`,`live`),
	CONSTRAINT `users_type_customer_chk` CHECK((`users`.`type` = 'staff' AND `users`.`customer_id` IS NULL) OR (`users`.`type` = 'customer' AND `users`.`customer_id` IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE `api_tokens` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`user_id` bigint unsigned NOT NULL,
	`name` varchar(100) NOT NULL,
	`token_id` varchar(32) NOT NULL,
	`token_hash` binary(32) NOT NULL,
	`scopes` longtext NOT NULL,
	`read_only` boolean NOT NULL DEFAULT false,
	`expires_at` datetime(3) NOT NULL,
	`last_used_at` datetime(3),
	`last_used_ip` varchar(45),
	`revoked_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `api_tokens_id` PRIMARY KEY(`id`),
	CONSTRAINT `api_tokens_token_id_uq` UNIQUE(`token_id`),
	CONSTRAINT `api_tokens_scopes_chk` CHECK(JSON_VALID(`api_tokens`.`scopes`))
);
--> statement-breakpoint
CREATE TABLE `auth_providers` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`type` enum('entra') NOT NULL,
	`tenant_id` varchar(64) NOT NULL,
	`client_id` varchar(64) NOT NULL,
	`client_secret_enc` varchar(1024),
	`key_version` int unsigned NOT NULL DEFAULT 1,
	`secret_expires_at` datetime(3),
	`enabled` boolean NOT NULL DEFAULT false,
	`settings` longtext NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`created_by` bigint unsigned,
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_by` bigint unsigned,
	CONSTRAINT `auth_providers_id` PRIMARY KEY(`id`),
	CONSTRAINT `auth_providers_type_uq` UNIQUE(`type`),
	CONSTRAINT `auth_providers_settings_chk` CHECK(JSON_VALID(`auth_providers`.`settings`))
);
--> statement-breakpoint
CREATE TABLE `entra_role_mappings` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`claim_type` enum('app_role','group') NOT NULL,
	`claim_value` varchar(128) NOT NULL,
	`role` enum('superadmin','netadmin','operator','readonly','customer_admin','customer_user') NOT NULL,
	`scope_type` enum('global','site','customer') NOT NULL DEFAULT 'global',
	`site_id` bigint unsigned,
	`customer_id` bigint unsigned,
	`scope_key` bigint unsigned GENERATED ALWAYS AS ((COALESCE(`site_id`, `customer_id`, 0))) STORED,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`created_by` bigint unsigned,
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_by` bigint unsigned,
	CONSTRAINT `entra_role_mappings_id` PRIMARY KEY(`id`),
	CONSTRAINT `entra_role_mappings_uq` UNIQUE(`claim_type`,`claim_value`,`role`,`scope_type`,`scope_key`),
	CONSTRAINT `entra_role_mappings_scope_chk` CHECK((`entra_role_mappings`.`scope_type` = 'global' AND `entra_role_mappings`.`site_id` IS NULL AND `entra_role_mappings`.`customer_id` IS NULL) OR (`entra_role_mappings`.`scope_type` = 'site' AND `entra_role_mappings`.`site_id` IS NOT NULL AND `entra_role_mappings`.`customer_id` IS NULL) OR (`entra_role_mappings`.`scope_type` = 'customer' AND `entra_role_mappings`.`customer_id` IS NOT NULL AND `entra_role_mappings`.`site_id` IS NULL))
);
--> statement-breakpoint
CREATE TABLE `rate_limit_buckets` (
	`key_hash` binary(32) NOT NULL,
	`window_start` datetime(3) NOT NULL,
	`count` int unsigned NOT NULL DEFAULT 0,
	`blocked_until` datetime(3),
	CONSTRAINT `rate_limit_buckets_key_hash` PRIMARY KEY(`key_hash`)
);
--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`user_id` bigint unsigned NOT NULL,
	`token_hash` binary(32) NOT NULL,
	`auth_method` enum('password','entra') NOT NULL,
	`stage` enum('mfa_pending','active') NOT NULL DEFAULT 'active',
	`mfa_attempts` smallint unsigned NOT NULL DEFAULT 0,
	`mfa_at` datetime(3),
	`reauth_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`last_seen_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`idle_expires_at` datetime(3) NOT NULL,
	`absolute_expires_at` datetime(3) NOT NULL,
	`ip` varchar(45),
	`user_agent` varchar(255),
	CONSTRAINT `sessions_id` PRIMARY KEY(`id`),
	CONSTRAINT `sessions_token_uq` UNIQUE(`token_hash`)
);
--> statement-breakpoint
CREATE TABLE `user_identities` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`user_id` bigint unsigned NOT NULL,
	`provider` enum('entra') NOT NULL,
	`tenant_id` varchar(64) NOT NULL,
	`subject` varchar(128) NOT NULL,
	`email_at_link` varchar(254),
	`linked_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`last_login_at` datetime(3),
	CONSTRAINT `user_identities_id` PRIMARY KEY(`id`),
	CONSTRAINT `user_identities_subject_uq` UNIQUE(`provider`,`tenant_id`,`subject`)
);
--> statement-breakpoint
CREATE TABLE `user_recovery_codes` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`user_id` bigint unsigned NOT NULL,
	`code_hash` binary(32) NOT NULL,
	`used_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `user_recovery_codes_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `user_tokens` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`user_id` bigint unsigned NOT NULL,
	`type` enum('invite','password_reset','email_change') NOT NULL,
	`token_hash` binary(32) NOT NULL,
	`payload` longtext,
	`expires_at` datetime(3) NOT NULL,
	`used_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`created_by` bigint unsigned,
	CONSTRAINT `user_tokens_id` PRIMARY KEY(`id`),
	CONSTRAINT `user_tokens_token_uq` UNIQUE(`token_hash`),
	CONSTRAINT `user_tokens_payload_chk` CHECK(`user_tokens`.`payload` IS NULL OR JSON_VALID(`user_tokens`.`payload`))
);
--> statement-breakpoint
CREATE TABLE `user_totp` (
	`user_id` bigint unsigned NOT NULL,
	`secret_enc` varchar(512) NOT NULL,
	`key_version` int unsigned NOT NULL DEFAULT 1,
	`confirmed_at` datetime(3),
	`last_used_step` bigint unsigned,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `user_totp_user_id` PRIMARY KEY(`user_id`)
);
--> statement-breakpoint
CREATE TABLE `audit_log` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`ts` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`actor_user_id` bigint unsigned,
	`actor_label` varchar(255) NOT NULL,
	`actor_type` enum('user','token','system') NOT NULL,
	`auth_method` enum('password','entra','api_token','system'),
	`ip` varchar(45),
	`request_id` varchar(64),
	`action` varchar(64) NOT NULL,
	`entity_type` varchar(32) NOT NULL,
	`entity_id` bigint unsigned,
	`entity_label` varchar(255),
	`customer_id` bigint unsigned,
	`site_id` bigint unsigned,
	`diff` longtext,
	`reason` varchar(500),
	CONSTRAINT `audit_log_id` PRIMARY KEY(`id`),
	CONSTRAINT `audit_log_diff_chk` CHECK(`audit_log`.`diff` IS NULL OR JSON_VALID(`audit_log`.`diff`))
);
--> statement-breakpoint
CREATE TABLE `import_jobs` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`user_id` bigint unsigned NOT NULL,
	`type` enum('addresses','prefixes') NOT NULL,
	`status` enum('validated','committed','failed','expired') NOT NULL,
	`filename` varchar(255) NOT NULL,
	`options` longtext,
	`stats` longtext,
	`report` longtext,
	`payload` longtext,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`expires_at` datetime(3) NOT NULL,
	`committed_at` datetime(3),
	CONSTRAINT `import_jobs_id` PRIMARY KEY(`id`),
	CONSTRAINT `import_jobs_options_chk` CHECK(`import_jobs`.`options` IS NULL OR JSON_VALID(`import_jobs`.`options`)),
	CONSTRAINT `import_jobs_stats_chk` CHECK(`import_jobs`.`stats` IS NULL OR JSON_VALID(`import_jobs`.`stats`)),
	CONSTRAINT `import_jobs_report_chk` CHECK(`import_jobs`.`report` IS NULL OR JSON_VALID(`import_jobs`.`report`))
);
--> statement-breakpoint
CREATE TABLE `system_state` (
	`state_key` varchar(64) NOT NULL,
	`value` longtext NOT NULL,
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_by` bigint unsigned,
	CONSTRAINT `system_state_state_key` PRIMARY KEY(`state_key`),
	CONSTRAINT `system_state_value_chk` CHECK(JSON_VALID(`system_state`.`value`))
);
--> statement-breakpoint
CREATE TABLE `vpn_endpoints` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`tunnel_id` bigint unsigned NOT NULL,
	`side` enum('a','b') NOT NULL,
	`site_id` bigint unsigned NOT NULL,
	`device_name` varchar(100),
	`gateway_id` bigint unsigned,
	`public_endpoint` varchar(255),
	`port` int unsigned,
	`tunnel_ip` varchar(45),
	`public_key` varchar(64),
	`ike_id` varchar(255),
	`asn` int unsigned,
	`keepalive` smallint unsigned,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`created_by` bigint unsigned,
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_by` bigint unsigned,
	CONSTRAINT `vpn_endpoints_id` PRIMARY KEY(`id`),
	CONSTRAINT `vpn_endpoints_side_uq` UNIQUE(`tunnel_id`,`side`),
	CONSTRAINT `vpn_endpoints_port_chk` CHECK(`vpn_endpoints`.`port` IS NULL OR `vpn_endpoints`.`port` BETWEEN 1 AND 65535)
);
--> statement-breakpoint
CREATE TABLE `vpn_routes` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`tunnel_id` bigint unsigned NOT NULL,
	`direction` enum('a_to_b','b_to_a') NOT NULL,
	`kind` enum('site_prefix','custom') NOT NULL,
	`prefix_id` bigint unsigned,
	`cidr` varchar(43),
	`family` tinyint unsigned,
	`ip_start` binary(16),
	`ip_end` binary(16),
	`metric` int unsigned,
	`nat` boolean NOT NULL DEFAULT false,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`created_by` bigint unsigned,
	CONSTRAINT `vpn_routes_id` PRIMARY KEY(`id`),
	CONSTRAINT `vpn_routes_kind_chk` CHECK((`vpn_routes`.`kind` = 'site_prefix' AND `vpn_routes`.`prefix_id` IS NOT NULL) OR (`vpn_routes`.`kind` = 'custom' AND `vpn_routes`.`cidr` IS NOT NULL AND `vpn_routes`.`family` IS NOT NULL AND `vpn_routes`.`ip_start` IS NOT NULL AND `vpn_routes`.`ip_end` IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE `vpn_transfer_pools` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`name` varchar(100) NOT NULL,
	`prefix_id` bigint unsigned NOT NULL,
	`family` tinyint unsigned NOT NULL,
	`alloc_prefix_len` tinyint unsigned NOT NULL,
	`is_default` boolean NOT NULL DEFAULT false,
	`description` varchar(500),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`created_by` bigint unsigned,
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_by` bigint unsigned,
	CONSTRAINT `vpn_transfer_pools_id` PRIMARY KEY(`id`),
	CONSTRAINT `vpn_transfer_pools_name_uq` UNIQUE(`name`),
	CONSTRAINT `vpn_transfer_pools_prefix_uq` UNIQUE(`prefix_id`)
);
--> statement-breakpoint
CREATE TABLE `vpn_tunnels` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`name` varchar(100) NOT NULL,
	`type` enum('wireguard','ipsec_ikev2','openvpn','gre','other') NOT NULL,
	`site_a_id` bigint unsigned NOT NULL,
	`site_b_id` bigint unsigned NOT NULL,
	`status` enum('planned','active','disabled','decommissioned') NOT NULL DEFAULT 'planned',
	`transfer_pool_id` bigint unsigned,
	`transfer_prefix_id` bigint unsigned,
	`routing` enum('static','bgp','ospf') NOT NULL DEFAULT 'static',
	`transit` boolean NOT NULL DEFAULT false,
	`mtu` smallint unsigned,
	`secret_location` varchar(255),
	`notes` text,
	`version` int NOT NULL DEFAULT 1,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`created_by` bigint unsigned,
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_by` bigint unsigned,
	CONSTRAINT `vpn_tunnels_id` PRIMARY KEY(`id`),
	CONSTRAINT `vpn_tunnels_name_uq` UNIQUE(`name`),
	CONSTRAINT `vpn_tunnels_sites_chk` CHECK(`vpn_tunnels`.`site_a_id` <> `vpn_tunnels`.`site_b_id`)
);
--> statement-breakpoint
ALTER TABLE `vlans` ADD CONSTRAINT `vlans_site_id_sites_id_fk` FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `assignment_history` ADD CONSTRAINT `assignment_history_customer_id_customers_id_fk` FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `dhcp_ranges` ADD CONSTRAINT `dhcp_ranges_prefix_id_prefixes_id_fk` FOREIGN KEY (`prefix_id`) REFERENCES `prefixes`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `ip_addresses` ADD CONSTRAINT `ip_addresses_prefix_id_prefixes_id_fk` FOREIGN KEY (`prefix_id`) REFERENCES `prefixes`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `ip_addresses` ADD CONSTRAINT `ip_addresses_customer_id_customers_id_fk` FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `network_dns_servers` ADD CONSTRAINT `network_dns_servers_prefix_id_prefixes_id_fk` FOREIGN KEY (`prefix_id`) REFERENCES `prefixes`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `network_gateways` ADD CONSTRAINT `network_gateways_prefix_id_prefixes_id_fk` FOREIGN KEY (`prefix_id`) REFERENCES `prefixes`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `network_gateways` ADD CONSTRAINT `network_gateways_ip_address_id_ip_addresses_id_fk` FOREIGN KEY (`ip_address_id`) REFERENCES `ip_addresses`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `network_settings` ADD CONSTRAINT `network_settings_prefix_id_prefixes_id_fk` FOREIGN KEY (`prefix_id`) REFERENCES `prefixes`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `network_settings` ADD CONSTRAINT `network_settings_vlan_id_vlans_id_fk` FOREIGN KEY (`vlan_id`) REFERENCES `vlans`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `prefixes` ADD CONSTRAINT `prefixes_parent_id_prefixes_id_fk` FOREIGN KEY (`parent_id`) REFERENCES `prefixes`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `prefixes` ADD CONSTRAINT `prefixes_site_id_sites_id_fk` FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `prefixes` ADD CONSTRAINT `prefixes_customer_id_customers_id_fk` FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `prefixes` ADD CONSTRAINT `prefixes_effective_customer_id_customers_id_fk` FOREIGN KEY (`effective_customer_id`) REFERENCES `customers`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `role_assignments` ADD CONSTRAINT `role_assignments_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `role_assignments` ADD CONSTRAINT `role_assignments_site_id_sites_id_fk` FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `role_assignments` ADD CONSTRAINT `role_assignments_customer_id_customers_id_fk` FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `users` ADD CONSTRAINT `users_customer_id_customers_id_fk` FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `api_tokens` ADD CONSTRAINT `api_tokens_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `entra_role_mappings` ADD CONSTRAINT `entra_role_mappings_site_id_sites_id_fk` FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `entra_role_mappings` ADD CONSTRAINT `entra_role_mappings_customer_id_customers_id_fk` FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `sessions` ADD CONSTRAINT `sessions_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `user_identities` ADD CONSTRAINT `user_identities_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `user_recovery_codes` ADD CONSTRAINT `user_recovery_codes_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `user_tokens` ADD CONSTRAINT `user_tokens_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `user_totp` ADD CONSTRAINT `user_totp_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `import_jobs` ADD CONSTRAINT `import_jobs_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `vpn_endpoints` ADD CONSTRAINT `vpn_endpoints_tunnel_id_vpn_tunnels_id_fk` FOREIGN KEY (`tunnel_id`) REFERENCES `vpn_tunnels`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `vpn_endpoints` ADD CONSTRAINT `vpn_endpoints_site_id_sites_id_fk` FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `vpn_endpoints` ADD CONSTRAINT `vpn_endpoints_gateway_id_network_gateways_id_fk` FOREIGN KEY (`gateway_id`) REFERENCES `network_gateways`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `vpn_routes` ADD CONSTRAINT `vpn_routes_tunnel_id_vpn_tunnels_id_fk` FOREIGN KEY (`tunnel_id`) REFERENCES `vpn_tunnels`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `vpn_routes` ADD CONSTRAINT `vpn_routes_prefix_id_prefixes_id_fk` FOREIGN KEY (`prefix_id`) REFERENCES `prefixes`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `vpn_transfer_pools` ADD CONSTRAINT `vpn_transfer_pools_prefix_id_prefixes_id_fk` FOREIGN KEY (`prefix_id`) REFERENCES `prefixes`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `vpn_tunnels` ADD CONSTRAINT `vpn_tunnels_site_a_id_sites_id_fk` FOREIGN KEY (`site_a_id`) REFERENCES `sites`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `vpn_tunnels` ADD CONSTRAINT `vpn_tunnels_site_b_id_sites_id_fk` FOREIGN KEY (`site_b_id`) REFERENCES `sites`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `vpn_tunnels` ADD CONSTRAINT `vpn_tunnels_transfer_pool_id_vpn_transfer_pools_id_fk` FOREIGN KEY (`transfer_pool_id`) REFERENCES `vpn_transfer_pools`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `vpn_tunnels` ADD CONSTRAINT `vpn_tunnels_transfer_prefix_id_prefixes_id_fk` FOREIGN KEY (`transfer_prefix_id`) REFERENCES `prefixes`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `customers_name_idx` ON `customers` (`name`);--> statement-breakpoint
CREATE INDEX `assignment_history_range_idx` ON `assignment_history` (`family`,`ip_start`,`ip_end`);--> statement-breakpoint
CREATE INDEX `assignment_history_customer_idx` ON `assignment_history` (`customer_id`,`released_at`);--> statement-breakpoint
CREATE INDEX `assignment_history_prefix_idx` ON `assignment_history` (`prefix_id`);--> statement-breakpoint
CREATE INDEX `assignment_history_address_idx` ON `assignment_history` (`ip_address_id`);--> statement-breakpoint
CREATE INDEX `dhcp_ranges_prefix_idx` ON `dhcp_ranges` (`prefix_id`,`ip_start`);--> statement-breakpoint
CREATE INDEX `ip_addresses_prefix_addr_idx` ON `ip_addresses` (`prefix_id`,`address`);--> statement-breakpoint
CREATE INDEX `ip_addresses_customer_idx` ON `ip_addresses` (`customer_id`);--> statement-breakpoint
CREATE INDEX `ip_addresses_hostname_idx` ON `ip_addresses` (`hostname`);--> statement-breakpoint
CREATE INDEX `ip_addresses_mac_idx` ON `ip_addresses` (`mac`);--> statement-breakpoint
CREATE INDEX `network_gateways_prefix_idx` ON `network_gateways` (`prefix_id`,`sort`);--> statement-breakpoint
CREATE INDEX `prefixes_range_idx` ON `prefixes` (`family`,`ip_start`,`ip_end`);--> statement-breakpoint
CREATE INDEX `prefixes_parent_idx` ON `prefixes` (`parent_id`);--> statement-breakpoint
CREATE INDEX `prefixes_eff_customer_idx` ON `prefixes` (`effective_customer_id`);--> statement-breakpoint
CREATE INDEX `prefixes_customer_idx` ON `prefixes` (`customer_id`);--> statement-breakpoint
CREATE INDEX `prefixes_site_idx` ON `prefixes` (`site_id`);--> statement-breakpoint
CREATE INDEX `prefixes_name_idx` ON `prefixes` (`name`);--> statement-breakpoint
CREATE INDEX `role_assignments_site_idx` ON `role_assignments` (`site_id`);--> statement-breakpoint
CREATE INDEX `role_assignments_customer_idx` ON `role_assignments` (`customer_id`);--> statement-breakpoint
CREATE INDEX `users_customer_idx` ON `users` (`customer_id`);--> statement-breakpoint
CREATE INDEX `api_tokens_user_idx` ON `api_tokens` (`user_id`);--> statement-breakpoint
CREATE INDEX `rate_limit_buckets_window_idx` ON `rate_limit_buckets` (`window_start`);--> statement-breakpoint
CREATE INDEX `sessions_user_idx` ON `sessions` (`user_id`);--> statement-breakpoint
CREATE INDEX `sessions_expiry_idx` ON `sessions` (`absolute_expires_at`);--> statement-breakpoint
CREATE INDEX `user_identities_user_idx` ON `user_identities` (`user_id`);--> statement-breakpoint
CREATE INDEX `user_recovery_codes_user_idx` ON `user_recovery_codes` (`user_id`);--> statement-breakpoint
CREATE INDEX `user_tokens_user_idx` ON `user_tokens` (`user_id`,`type`);--> statement-breakpoint
CREATE INDEX `audit_log_entity_idx` ON `audit_log` (`entity_type`,`entity_id`,`ts`);--> statement-breakpoint
CREATE INDEX `audit_log_customer_idx` ON `audit_log` (`customer_id`,`ts`);--> statement-breakpoint
CREATE INDEX `audit_log_actor_idx` ON `audit_log` (`actor_user_id`,`ts`);--> statement-breakpoint
CREATE INDEX `audit_log_action_idx` ON `audit_log` (`action`,`ts`);--> statement-breakpoint
CREATE INDEX `audit_log_ts_idx` ON `audit_log` (`ts`);--> statement-breakpoint
CREATE INDEX `import_jobs_user_idx` ON `import_jobs` (`user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `vpn_endpoints_site_idx` ON `vpn_endpoints` (`site_id`);--> statement-breakpoint
CREATE INDEX `vpn_routes_tunnel_idx` ON `vpn_routes` (`tunnel_id`);--> statement-breakpoint
CREATE INDEX `vpn_routes_prefix_idx` ON `vpn_routes` (`prefix_id`);--> statement-breakpoint
CREATE INDEX `vpn_tunnels_site_a_idx` ON `vpn_tunnels` (`site_a_id`);--> statement-breakpoint
CREATE INDEX `vpn_tunnels_site_b_idx` ON `vpn_tunnels` (`site_b_id`);