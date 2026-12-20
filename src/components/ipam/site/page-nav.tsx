import Link from 'next/link';
import { Button } from '@/components/ui/button';

/**
 * Seitenwechsel für Keyset-Listen: Es gibt nur „Weiter“ und „Erste Seite“ (der Cursor kennt
 * keine Rückwärtsrichtung). Die Seite baut die Ziel-URLs mit allen Filtern.
 */
export function PageNav({
  firstHref,
  nextHref,
  labels,
}: {
  /** `null` auf der ersten Seite. */
  firstHref: string | null;
  nextHref: string | null;
  labels: { first: string; next: string };
}) {
  if (!firstHref && !nextHref) return null;
  return (
    <nav className="flex items-center justify-end gap-2" aria-label="pagination">
      {firstHref ? (
        <Button asChild variant="outline" size="sm">
          <Link href={firstHref}>{labels.first}</Link>
        </Button>
      ) : null}
      {nextHref ? (
        <Button asChild variant="outline" size="sm">
          <Link href={nextHref}>{labels.next}</Link>
        </Button>
      ) : null}
    </nav>
  );
}
