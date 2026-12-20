import { Building2, Hash, Network, Server, SquareStack, User, Users } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ComponentType } from 'react';
import { IpText } from '@/components/common/ip-text';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import type { SearchHit } from '@/server/contracts/search';

export const HIT_ICONS: Record<SearchHit['type'], ComponentType<{ className?: string }>> = {
  address: Server,
  network: Network,
  container: SquareStack,
  customer: Users,
  site: Building2,
  vlan: Hash,
  user: User,
};

const IP_TYPES = new Set<SearchHit['type']>(['address', 'network', 'container']);

/** Treffer einer Suche (reine Darstellung). */
export function SearchResults({
  hits,
  className,
}: {
  hits: readonly SearchHit[];
  className?: string;
}) {
  const t = useTranslations('search');
  return (
    <ul
      className={cn('flex flex-col divide-y rounded-lg border', className)}
      data-testid="search-results"
    >
      {hits.map((hit) => {
        const Icon = HIT_ICONS[hit.type];
        const matched = t.has(`matched.${hit.matchedField}` as 'matched.name')
          ? t(`matched.${hit.matchedField}` as 'matched.name')
          : hit.matchedField;
        return (
          <li key={`${hit.type}-${hit.id}`}>
            <Link
              href={hit.href}
              className="flex items-center gap-3 px-3 py-2 hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
            >
              <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-medium">
                  {IP_TYPES.has(hit.type) ? <IpText>{hit.label}</IpText> : hit.label}
                </span>
                {hit.sublabel ? (
                  <span className="truncate text-xs text-muted-foreground">{hit.sublabel}</span>
                ) : null}
              </span>
              <span className="hidden text-xs text-muted-foreground sm:inline">{matched}</span>
              <Badge variant="outline">{t(`type.${hit.type}`)}</Badge>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
