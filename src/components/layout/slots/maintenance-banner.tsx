import { Wrench } from 'lucide-react';
import { getFormatter, getTranslations } from 'next-intl/server';
import { systemStateService } from '@/server/services/system-state';

/**
 * Layout-Slot (AP-00). Besitzer: AP-B1.
 * Hinweis im Wartungsmodus (App ist während eines Updates read-only).
 * Die Layouts binden diesen Slot fest ein; das zuständige Paket ersetzt nur den Inhalt dieser
 * Datei (Export-Name und Props bleiben), damit Layout und Fachpaket nicht dieselbe Datei ändern.
 */
export async function MaintenanceBannerSlot() {
  let state: Awaited<ReturnType<typeof systemStateService.get<'maintenance'>>>;
  try {
    // Kurz gecacht (≤ 5 s); die Einzelheiten nur lesen, wenn der Modus aktiv ist.
    if (!(await systemStateService.isMaintenance())) return null;
    state = await systemStateService.get('maintenance');
  } catch {
    // Zustand nicht lesbar: Schreibzugriffe lehnt `assertWritable()` ab; der Seitenaufbau
    // soll daran nicht scheitern.
    return null;
  }
  if (!state?.enabled) return null;

  const [t, format] = await Promise.all([getTranslations('auth.maintenance'), getFormatter()]);
  const since = state.since ? new Date(state.since) : null;

  return (
    <div
      role="status"
      data-testid="maintenance-banner"
      className="flex items-start gap-3 border-b border-amber-300 bg-amber-100 px-4 py-2 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100"
    >
      <Wrench className="mt-0.5 size-4 shrink-0" aria-hidden />
      <p>
        <span className="font-medium">{t('title')}:</span> {t('description')}
        {state.reason ? <> {t('reason', { reason: state.reason })}</> : null}
        {since && !Number.isNaN(since.getTime()) ? (
          <>
            {' '}
            (
            {t('since', {
              since: format.dateTime(since, { dateStyle: 'short', timeStyle: 'short' }),
            })}
            )
          </>
        ) : null}
      </p>
    </div>
  );
}
