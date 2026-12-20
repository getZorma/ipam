import Link from 'next/link';
import { Fragment, type ReactNode } from 'react';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb';
import { cn } from '@/lib/utils';

export interface Crumb {
  label: ReactNode;
  /** Ohne `href` = aktuelle Seite. */
  href?: string;
}

/**
 * Seitenkopf: Brotkrumen, Titel (h1), Beschreibung, Metadaten und Aktionen rechts.
 * Server- und Client-tauglich (keine Hooks); `breadcrumbLabel` ist der zugängliche Name der Navigation.
 */
export function PageHeader({
  title,
  description,
  breadcrumbs,
  breadcrumbLabel = 'Breadcrumb',
  actions,
  meta,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  breadcrumbs?: readonly Crumb[];
  breadcrumbLabel?: string;
  /** Primäre Aktionen (Schaltflächen); stehen rechts neben dem Titel, mobil darunter. */
  actions?: ReactNode;
  /** Badges/Kennzahlen direkt unter dem Titel. */
  meta?: ReactNode;
  className?: string;
}) {
  return (
    <header className={cn('flex flex-col gap-1.5', className)} data-slot="page-header">
      {breadcrumbs && breadcrumbs.length > 0 ? (
        <Breadcrumb aria-label={breadcrumbLabel}>
          <BreadcrumbList>
            {breadcrumbs.map((crumb, index) => {
              const last = index === breadcrumbs.length - 1;
              return (
                <Fragment key={index}>
                  <BreadcrumbItem>
                    {crumb.href && !last ? (
                      <BreadcrumbLink asChild>
                        <Link href={crumb.href}>{crumb.label}</Link>
                      </BreadcrumbLink>
                    ) : (
                      <BreadcrumbPage>{crumb.label}</BreadcrumbPage>
                    )}
                  </BreadcrumbItem>
                  {last ? null : <BreadcrumbSeparator />}
                </Fragment>
              );
            })}
          </BreadcrumbList>
        </Breadcrumb>
      ) : null}
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="text-xl font-semibold tracking-tight text-balance">{title}</h1>
          {description ? (
            <p className="max-w-prose text-sm text-muted-foreground">{description}</p>
          ) : null}
          {meta ? <div className="mt-0.5 flex flex-wrap items-center gap-2">{meta}</div> : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
    </header>
  );
}
