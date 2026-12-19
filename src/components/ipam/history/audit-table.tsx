import { useTranslations } from 'next-intl';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { AuditStaffDto } from '@/server/contracts/audit';
import { DiffView } from './diff-view';
import { EntryAction, EntryActor, EntryEntity, EntryTime } from './entry-parts';

/** Tabelle des gesamten Audit-Logs (nur Betreiber, Seite `/audit`). */
export function AuditTable({ entries }: { entries: readonly AuditStaffDto[] }) {
  const t = useTranslations('audit');
  if (entries.length === 0) {
    return <p className="py-6 text-center text-sm text-muted-foreground">{t('empty')}</p>;
  }
  return (
    <Table data-testid="audit-table">
      <TableHeader>
        <TableRow>
          <TableHead>{t('columns.ts')}</TableHead>
          <TableHead>{t('columns.actor')}</TableHead>
          <TableHead>{t('columns.action')}</TableHead>
          <TableHead>{t('columns.entity')}</TableHead>
          <TableHead>{t('columns.details')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {entries.map((entry) => (
          <TableRow key={entry.id} className="align-top" data-testid="audit-row">
            <TableCell className="text-xs whitespace-nowrap">
              <EntryTime ts={entry.ts} />
            </TableCell>
            <TableCell className="text-sm">
              <div className="flex flex-col gap-0.5">
                <EntryActor entry={entry} />
                {entry.ip && (
                  <span className="font-mono text-xs text-muted-foreground" title={t('meta.ip')}>
                    {entry.ip}
                  </span>
                )}
              </div>
            </TableCell>
            <TableCell className="text-sm">
              <EntryAction action={entry.action} />
            </TableCell>
            <TableCell>
              <EntryEntity entry={entry} />
            </TableCell>
            <TableCell className="max-w-md text-sm whitespace-normal">
              {entry.reason && (
                <p className="mb-1 text-xs">
                  <span className="text-muted-foreground">{t('meta.reason')}: </span>
                  {entry.reason}
                </p>
              )}
              {entry.diff && Object.keys(entry.diff).length > 0 ? (
                <details>
                  <summary className="cursor-pointer text-xs text-muted-foreground">
                    {t('diff.show')}
                  </summary>
                  <div className="pt-1">
                    <DiffView diff={entry.diff} />
                  </div>
                </details>
              ) : null}
              {entry.requestId && (
                <p className="font-mono text-[0.7rem] text-muted-foreground">
                  {t('meta.requestId')}: {entry.requestId}
                </p>
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
