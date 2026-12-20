import type { ReactNode } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { cn } from '@/lib/utils';

/** Kennzahl: Bezeichnung, Wert, optional Zusatz (z. B. Meter oder Hinweis). */
export function StatTile({
  label,
  value,
  hint,
  children,
  className,
}: {
  label: ReactNode;
  value?: ReactNode;
  hint?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <Card className={cn('gap-2 py-4', className)} data-testid="stat-tile">
      <CardContent className="flex flex-col gap-1.5 px-4">
        <span className="text-xs font-medium text-muted-foreground">{label}</span>
        {value !== undefined ? (
          <span className="text-2xl font-semibold tracking-tight tabular-nums">{value}</span>
        ) : null}
        {children}
        {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
      </CardContent>
    </Card>
  );
}
