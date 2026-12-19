import { useFormatter, useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import type { AuditCustomerDto, AuditStaffDto } from '@/server/contracts/audit';

export interface NetworkHistoryProps {
  entries: readonly (AuditStaffDto | AuditCustomerDto)[];
}

const isStaffEntry = (entry: AuditStaffDto | AuditCustomerDto): entry is AuditStaffDto =>
  'actorType' in entry;

/**
 * Schlanke Verlaufsliste (Zeitpunkt, Akteur, Aktion, Objekt, Begründung). Bis `HistoryList`
 * aus AP-03 gemergt ist, nutzen Netz- und Portalseiten diese Liste; sie hat dieselben DTOs
 * als Eingabe und lässt sich dann durch den gemeinsamen Baustein ersetzen.
 */
export function NetworkHistory({ entries }: NetworkHistoryProps) {
  const t = useTranslations('networks.history');
  const tAudit = useTranslations('audit') as unknown as {
    has: (k: string) => boolean;
    (k: string): string;
  };
  const format = useFormatter();
  if (entries.length === 0) {
    return <p className="text-sm text-muted-foreground">{t('empty')}</p>;
  }
  return (
    <ol className="grid gap-2" data-testid="network-history">
      {entries.map((entry) => (
        <li
          key={entry.id}
          className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border px-3 py-2 text-sm"
        >
          <time dateTime={entry.ts} className="text-xs text-muted-foreground">
            {format.dateTime(new Date(entry.ts), { dateStyle: 'medium', timeStyle: 'short' })}
          </time>
          <span className="font-medium">
            {entry.actorIsOperator && !isStaffEntry(entry) ? t('operator') : entry.actorLabel}
          </span>
          <Badge variant="outline">
            {tAudit.has(`actions.${entry.action}`)
              ? tAudit(`actions.${entry.action}`)
              : entry.action}
          </Badge>
          {entry.entityLabel ? <span className="ip-text text-xs">{entry.entityLabel}</span> : null}
          {isStaffEntry(entry) && entry.reason ? (
            <span className="text-muted-foreground">„{entry.reason}“</span>
          ) : null}
        </li>
      ))}
    </ol>
  );
}
