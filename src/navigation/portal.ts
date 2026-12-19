/**
 * Navigation des Kundenportals als Daten (AP-00). Das Portal enthält keine Verwaltungsseiten –
 * auch nicht ausgeblendet (Plan A §4.1).
 */
import {
  Download,
  FileClock,
  Hash,
  LayoutDashboard,
  Network,
  ShieldCheck,
  Users,
} from 'lucide-react';
import type { NavGroup } from './types';

export const PORTAL_NAV: readonly NavGroup[] = [
  {
    id: 'portal',
    labelKey: 'portal',
    items: [
      {
        id: 'portalHome',
        labelKey: 'portalHome',
        href: '/portal',
        icon: LayoutDashboard,
        match: 'exact',
        owner: 'AP-14',
      },
      {
        id: 'portalNetworks',
        labelKey: 'portalNetworks',
        href: '/portal/networks',
        icon: Network,
        permissions: ['prefix.read'],
        owner: 'AP-14',
      },
      {
        id: 'portalAddresses',
        labelKey: 'portalAddresses',
        href: '/portal/addresses',
        icon: Hash,
        permissions: ['address.read'],
        owner: 'AP-14',
      },
      {
        id: 'portalHistory',
        labelKey: 'portalHistory',
        href: '/portal/history',
        icon: FileClock,
        permissions: ['history.read'],
        owner: 'AP-14',
      },
      {
        id: 'portalExport',
        labelKey: 'portalExport',
        href: '/portal/export',
        icon: Download,
        permissions: ['export.csv'],
        owner: 'AP-14',
      },
      {
        id: 'portalUsers',
        labelKey: 'portalUsers',
        href: '/portal/users',
        icon: Users,
        permissions: ['customer_user.manage'],
        owner: 'AP-06',
      },
    ],
  },
  {
    id: 'account',
    labelKey: 'account',
    items: [
      {
        id: 'accountSecurity',
        labelKey: 'accountSecurity',
        href: '/account/security',
        icon: ShieldCheck,
        owner: 'AP-B3',
      },
    ],
  },
];
