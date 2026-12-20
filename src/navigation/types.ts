import type { LucideIcon } from 'lucide-react';
import type navMessages from '@/i18n/messages/de/nav.json';
import type { Permission } from '@/server/authz/permissions';

/** Schlüssel im Messages-Namespace `nav`. */
export type NavLabelKey = Exclude<keyof typeof navMessages, 'groups'>;
export type NavGroupKey = keyof (typeof navMessages)['groups'];

export interface NavItem {
  id: string;
  labelKey: NavLabelKey;
  href: string;
  icon: LucideIcon;
  /**
   * Sichtbar, wenn der Akteur eines dieser Rechte in irgendeinem Scope hat; ohne Angabe für alle
   * Angemeldeten. Dient nur der Bedienführung – die Seiten prüfen selbst über die Services.
   */
  permissions?: readonly Permission[];
  /** `exact`: nur bei genau diesem Pfad aktiv (Standard: Pfadpräfix). */
  match?: 'exact' | 'prefix';
  /** Arbeitspaket, dem die Zielseite gehört (Dokumentation). */
  owner: string;
}

export interface NavGroup {
  id: string;
  labelKey: NavGroupKey;
  items: readonly NavItem[];
}
