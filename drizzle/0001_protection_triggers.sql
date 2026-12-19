-- Zorma IPAM – handgeschriebener Teil der Erstmigration (AP-00):
--   1. Seed der Adressräume (Sperrobjekt je Adressfamilie, keine VRFs)
--   2. Audit-Log: append-only
--   3. Gateway-Schutz Ebene 4 (Plan A §2.3) und Konsistenz Adresse ↔ Netz
--
-- Fehlermeldungen der Trigger beginnen mit `ipam:` und werden in
-- src/server/db/errors.ts auf Fehlerklassen abgebildet.

INSERT INTO `address_spaces` (`family`, `name`) VALUES (4, 'IPv4'), (6, 'IPv6')
  ON DUPLICATE KEY UPDATE `name` = VALUES(`name`);
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- audit_log: keine Änderung; Löschen nur im Aufbewahrungs-Löschlauf
-- (Sitzungsvariable @ipam_audit_purge = 1, eigener DB-Benutzer mit DELETE-Recht).
-- ---------------------------------------------------------------------------
CREATE TRIGGER `audit_log_bu` BEFORE UPDATE ON `audit_log` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ipam:audit_immutable';
END
--> statement-breakpoint
CREATE TRIGGER `audit_log_bd` BEFORE DELETE ON `audit_log` FOR EACH ROW
BEGIN
  IF COALESCE(@ipam_audit_purge, 0) <> 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ipam:audit_immutable';
  END IF;
END
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- ip_addresses: Gateway-Zeilen sind nur im Kontext „Netz bearbeiten“ schreibbar
-- (@ipam_network_edit = 1, gesetzt von withNetworkEditContext()).
-- Zusätzlich: Adresse liegt in einem aktiven Prefix mit kind = 'network'.
-- ---------------------------------------------------------------------------
CREATE TRIGGER `ip_addresses_bi` BEFORE INSERT ON `ip_addresses` FOR EACH ROW
BEGIN
  DECLARE v_kind VARCHAR(16) DEFAULT NULL;
  DECLARE v_family TINYINT UNSIGNED DEFAULT NULL;
  DECLARE v_start BINARY(16) DEFAULT NULL;
  DECLARE v_end BINARY(16) DEFAULT NULL;

  IF NEW.`status` = 'gateway' AND COALESCE(@ipam_network_edit, 0) <> 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ipam:gateway_protected';
  END IF;

  SELECT `kind`, `family`, `ip_start`, `ip_end` INTO v_kind, v_family, v_start, v_end
    FROM `prefixes` WHERE `id` = NEW.`prefix_id` AND `deleted_at` IS NULL;
  IF v_kind IS NULL OR v_kind <> 'network' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ipam:address_prefix_not_network';
  END IF;
  IF v_family <> NEW.`family` OR NEW.`address` < v_start OR NEW.`address` > v_end THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ipam:address_outside_network';
  END IF;
END
--> statement-breakpoint
CREATE TRIGGER `ip_addresses_bu` BEFORE UPDATE ON `ip_addresses` FOR EACH ROW
BEGIN
  DECLARE v_kind VARCHAR(16) DEFAULT NULL;
  DECLARE v_family TINYINT UNSIGNED DEFAULT NULL;
  DECLARE v_start BINARY(16) DEFAULT NULL;
  DECLARE v_end BINARY(16) DEFAULT NULL;

  IF (OLD.`status` = 'gateway' OR NEW.`status` = 'gateway')
     AND COALESCE(@ipam_network_edit, 0) <> 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ipam:gateway_protected';
  END IF;

  -- Eine Adresse verliert den Status 'gateway' erst, nachdem ihre Gateway-Zeile entfernt wurde.
  IF OLD.`status` = 'gateway' AND NEW.`status` <> 'gateway'
     AND EXISTS (SELECT 1 FROM `network_gateways` WHERE `ip_address_id` = OLD.`id`) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ipam:gateway_row_exists';
  END IF;

  IF NEW.`prefix_id` <> OLD.`prefix_id` OR NEW.`address` <> OLD.`address`
     OR NEW.`family` <> OLD.`family` THEN
    SELECT `kind`, `family`, `ip_start`, `ip_end` INTO v_kind, v_family, v_start, v_end
      FROM `prefixes` WHERE `id` = NEW.`prefix_id` AND `deleted_at` IS NULL;
    IF v_kind IS NULL OR v_kind <> 'network' THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ipam:address_prefix_not_network';
    END IF;
    IF v_family <> NEW.`family` OR NEW.`address` < v_start OR NEW.`address` > v_end THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ipam:address_outside_network';
    END IF;
  END IF;
END
--> statement-breakpoint
CREATE TRIGGER `ip_addresses_bd` BEFORE DELETE ON `ip_addresses` FOR EACH ROW
BEGIN
  IF OLD.`status` = 'gateway' AND COALESCE(@ipam_network_edit, 0) <> 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ipam:gateway_protected';
  END IF;
END
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- network_gateways: jeder Schreibzugriff nur im Kontext „Netz bearbeiten“;
-- die referenzierte Adresszeile gehört zum selben Netz und hat status = 'gateway'.
-- ---------------------------------------------------------------------------
CREATE TRIGGER `network_gateways_bi` BEFORE INSERT ON `network_gateways` FOR EACH ROW
BEGIN
  IF COALESCE(@ipam_network_edit, 0) <> 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ipam:gateway_protected';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM `ip_addresses`
                  WHERE `id` = NEW.`ip_address_id` AND `prefix_id` = NEW.`prefix_id`
                    AND `status` = 'gateway') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ipam:gateway_address_mismatch';
  END IF;
END
--> statement-breakpoint
CREATE TRIGGER `network_gateways_bu` BEFORE UPDATE ON `network_gateways` FOR EACH ROW
BEGIN
  IF COALESCE(@ipam_network_edit, 0) <> 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ipam:gateway_protected';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM `ip_addresses`
                  WHERE `id` = NEW.`ip_address_id` AND `prefix_id` = NEW.`prefix_id`
                    AND `status` = 'gateway') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ipam:gateway_address_mismatch';
  END IF;
END
--> statement-breakpoint
CREATE TRIGGER `network_gateways_bd` BEFORE DELETE ON `network_gateways` FOR EACH ROW
BEGIN
  IF COALESCE(@ipam_network_edit, 0) <> 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ipam:gateway_protected';
  END IF;
END
