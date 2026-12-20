import 'server-only';
import type { PoolOption, SiteOption } from '@/components/ipam/vpn/types';
import type { Actor } from '@/server/authz/types';
import { siteService, vpnService } from '@/server/services';

/** Standorte für die Auswahl. */
export async function loadSiteOptions(actor: Actor): Promise<SiteOption[]> {
  return siteService.listAll(actor);
}

export async function loadPoolOptions(actor: Actor): Promise<PoolOption[]> {
  return (await vpnService.listPools(actor)).map((p) => ({
    id: p.id,
    name: p.name,
    family: p.family,
    cidr: p.prefix.cidr,
    isDefault: p.isDefault,
  }));
}
