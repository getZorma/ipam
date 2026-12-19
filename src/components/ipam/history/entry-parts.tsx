import { useFormatter, useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import type { AuditEntityType } from '@/server/contracts/audit';
import { type HistoryEntry, isStaffEntry, staffEntityHref } from './format';

/** Zeitpunkt eines Eintrags (lokal formatiert, ISO im `dateTime`-Attribut). */
export function EntryTime({ ts }: { ts: string }) {
  const format = useFormatter();
  return (
    <time dateTime={ts} className="tabular-nums">
      {format.dateTime(new Date(ts), { dateStyle: 'medium', timeStyle: 'medium' })}
    </time>
  );
}

/** Akteur: interne Akteure in der Kundensicht als „Betreiber“; Tokens/System markiert. */
export function EntryActor({ entry }: { entry: HistoryEntry }) {
  const t = useTranslations('audit');
  const label = !isStaffEntry(entry) && entry.actorIsOperator ? t('operator') : entry.actorLabel;
  return (
    <span className="inline-flex items-center gap-1.5">
      <span>{label}</span>
      {isStaffEntry(entry) && entry.actorType !== 'user' && (
        <Badge variant="outline">{t(`actorTypes.${entry.actorType}`)}</Badge>
      )}
    </span>
  );
}

export function EntryAction({ action }: { action: HistoryEntry['action'] }) {
  const t = useTranslations('audit');
  // Unbekannte Aktionen (ältere/fremde Einträge) erscheinen unübersetzt.
  const key = `actions.${action}` as const;
  return (
    <span className="font-medium" title={action}>
      {t.has(key) ? t(key) : action}
    </span>
  );
}

/** Objekt (Typ + Bezeichnung); optional verlinkt. */
export function EntryEntity({
  entry,
  href,
}: {
  entry: HistoryEntry;
  /** Standard: Betreiber-Link aus {@link staffEntityHref}; `null` = ohne Link. */
  href?: string | null;
}) {
  const t = useTranslations('audit');
  const target =
    href === undefined
      ? staffEntityHref(entry.entityType as AuditEntityType, entry.entityId)
      : href;
  const label = entry.entityLabel ?? (entry.entityId !== null ? `#${entry.entityId}` : '');
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <Badge variant="secondary">
        {t.has(`entityTypes.${entry.entityType}`)
          ? t(`entityTypes.${entry.entityType}`)
          : entry.entityType}
      </Badge>
      {target ? (
        <a href={target} className="font-mono text-xs underline-offset-4 hover:underline">
          {label}
        </a>
      ) : (
        <span className="font-mono text-xs">{label}</span>
      )}
    </span>
  );
}
