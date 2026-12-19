import { useFormatter, useTranslations } from 'next-intl';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { AuditStaffDto } from '@/server/contracts/audit';

/**
 * Verlauf eines Kunden (Reiter „Historie“). Schlanke Fassung, bis `HistoryList` aus AP-03
 * gemergt ist; dann lässt sich dieser Reiter darauf umstellen.
 */
export function CustomerHistory({ entries }: { entries: readonly AuditStaffDto[] }) {
  const t = useTranslations('customers.history');
  const format = useFormatter();
  if (entries.length === 0) {
    return (
      <p className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
        {t('empty')}
      </p>
    );
  }
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t('time')}</TableHead>
          <TableHead>{t('actor')}</TableHead>
          <TableHead>{t('action')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {entries.map((entry) => (
          <TableRow key={entry.id}>
            <TableCell className="whitespace-nowrap">
              {format.dateTime(new Date(entry.ts), { dateStyle: 'medium', timeStyle: 'short' })}
            </TableCell>
            <TableCell>{entry.actorLabel}</TableCell>
            <TableCell>
              <span className="font-mono text-xs">{entry.action}</span>
              {entry.entityLabel ? (
                <span className="ml-2 text-muted-foreground">{entry.entityLabel}</span>
              ) : null}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
