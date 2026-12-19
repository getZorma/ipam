import { useTranslations } from 'next-intl';
import { DiffView } from './diff-view';
import { EntryAction, EntryActor, EntryEntity, EntryTime } from './entry-parts';
import { type HistoryEntry, isStaffEntry } from './format';

export interface HistoryListProps {
  /** Einträge aus `auditService.history()` bzw. `recent()` – neueste zuerst. */
  entries: readonly HistoryEntry[];
  /** Link zur nächsten (älteren) Seite, z. B. `?historyCursor=<nextCursor>`; ohne ⇒ kein Link. */
  moreHref?: string | null;
  /** Objekt je Eintrag anzeigen (Kundenverlauf, Dashboard). Standard: aus. */
  showEntity?: boolean;
  /**
   * Link zum Objekt eines Eintrags. Standard: Betreiber-Seiten; im Portal eigene Links
   * übergeben oder `() => null`.
   */
  entityHref?: (entry: HistoryEntry) => string | null;
  /** Überschrift; `null` = keine. Standard: „Verlauf“. */
  title?: string | null;
}

/**
 * Objektverlauf (AP-03) – eingebunden von AP-12 (Netz, Adresse), AP-13 (Stammdaten, Kunde)
 * und AP-14 (Portal). Reine Komponente ohne Datenzugriff: Die Seite lädt die Einträge über
 * `auditService.history(actor, …)` und reicht sie als Props durch. Kundensicht und
 * Betreibersicht unterscheiden sich nur über die DTO-Form (Kunden: „Betreiber“, keine
 * internen Felder, keine Begründung).
 */
export function HistoryList({
  entries,
  moreHref,
  showEntity = false,
  entityHref,
  title,
}: HistoryListProps) {
  const t = useTranslations('audit');
  const heading = title === undefined ? t('history.title') : title;
  return (
    <section className="flex flex-col gap-3" data-testid="history-list">
      {heading && <h2 className="text-lg font-semibold tracking-tight">{heading}</h2>}
      {entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('history.empty')}</p>
      ) : (
        <ol className="flex flex-col gap-3 border-l pl-4">
          {entries.map((entry) => (
            <li
              key={entry.id}
              className="relative flex flex-col gap-1 text-sm"
              data-testid="history-entry"
              data-action={entry.action}
            >
              <span
                aria-hidden
                className="absolute top-1.5 -left-[1.3rem] size-2 rounded-full bg-primary"
              />
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <EntryAction action={entry.action} />
                {showEntity && (
                  <EntryEntity entry={entry} href={entityHref ? entityHref(entry) : undefined} />
                )}
              </div>
              <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                <EntryTime ts={entry.ts} />
                <span aria-hidden>·</span>
                <EntryActor entry={entry} />
              </div>
              {isStaffEntry(entry) && entry.reason && (
                <p className="text-xs">
                  <span className="text-muted-foreground">{t('meta.reason')}: </span>
                  {entry.reason}
                </p>
              )}
              {entry.diff && Object.keys(entry.diff).length > 0 && (
                <details className="rounded-md border bg-muted/30 px-2 py-1">
                  <summary className="cursor-pointer text-xs text-muted-foreground">
                    {t('diff.show')}
                  </summary>
                  <div className="pt-1">
                    <DiffView diff={entry.diff} />
                  </div>
                </details>
              )}
            </li>
          ))}
        </ol>
      )}
      {moreHref && (
        <a href={moreHref} className="text-sm text-primary underline-offset-4 hover:underline">
          {t('history.more')}
        </a>
      )}
    </section>
  );
}
