import { Search } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

/**
 * Filterleiste der Listen als einfaches GET-Formular (funktioniert ohne Client-JavaScript und
 * hält die Filter in der URL). Weitere Felder (`extra`) stehen rechts neben der Suche.
 */
export function ListFilter({
  action,
  q,
  searchLabel,
  submitLabel,
  extra,
}: {
  action: string;
  q?: string;
  searchLabel: string;
  submitLabel: string;
  extra?: ReactNode;
}) {
  return (
    <form action={action} method="get" className="flex flex-wrap items-center gap-2" role="search">
      <Input
        type="search"
        name="q"
        defaultValue={q}
        placeholder={searchLabel}
        aria-label={searchLabel}
        className="max-w-xs"
      />
      {extra}
      <Button type="submit" variant="outline" size="sm">
        <Search aria-hidden />
        {submitLabel}
      </Button>
    </form>
  );
}
