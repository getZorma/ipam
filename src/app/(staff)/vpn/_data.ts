import 'server-only';
import type { PoolOption, SiteOption } from '@/components/ipam/vpn/types';
import type { Actor } from '@/server/authz/types';
import { withMockFallback } from '@/server/mocks/fallback';
import { mockSites } from '@/server/mocks/fixtures';
import { siteService, vpnService } from '@/server/services';

/** Standorte für die Auswahl (AP-04; bis zum Merge mit `IPAM_UI_MOCKS=1` aus den Fixtures). */
export async function loadSiteOptions(actor: Actor): Promise<SiteOption[]> {
  return withMockFallback(
    () => siteService.listAll(actor),
    () => mockSites.map((s) => ({ id: s.id, code: s.code, name: s.name })),
  );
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
