import Link from 'next/link';
import { cn } from '@/lib/utils';

export interface LinkTab {
  id: string;
  label: string;
  href: string;
}

/**
 * Reiter als Links (Server-Seiten laden nur die Daten des aktiven Reiters). Optik wie shadcn
 * `Tabs`, Semantik als Navigation mit `aria-current`.
 */
export function LinkTabs({
  tabs,
  active,
  label,
}: {
  tabs: readonly LinkTab[];
  active: string;
  label: string;
}) {
  return (
    <nav aria-label={label} className="border-b">
      <ul className="-mb-px flex flex-wrap gap-1">
        {tabs.map((tab) => (
          <li key={tab.id}>
            <Link
              href={tab.href}
              aria-current={tab.id === active ? 'page' : undefined}
              className={cn(
                'inline-flex h-9 items-center border-b-2 px-3 text-sm font-medium transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
                tab.id === active
                  ? 'border-primary text-foreground'
                  : 'border-transparent text-muted-foreground hover:text-foreground',
              )}
            >
              {tab.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
