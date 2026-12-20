import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { diffRows, formatValue } from './format';

function Value({ value, className }: { value: unknown; className?: string }) {
  const t = useTranslations('audit.diff');
  const text = formatValue(value);
  if (text === null) {
    return <span className="text-muted-foreground">{t('null')}</span>;
  }
  return <span className={cn('font-mono text-xs break-all', className)}>{text}</span>;
}

/**
 * Differenz eines Audit-Eintrags als Tabelle (Feld · Vorher · Nachher). Reine Komponente –
 * in Server- und Client-Komponenten verwendbar. Kunden erhalten bereits gefilterte Differenzen.
 */
export function DiffView({ diff }: { diff: Record<string, unknown> | null | undefined }) {
  const t = useTranslations('audit.diff');
  const { kind, rows } = diffRows(diff);
  if (rows.length === 0) {
    return <p className="text-xs text-muted-foreground">{t('none')}</p>;
  }
  return (
    <div className="flex flex-col gap-1" data-testid="audit-diff" data-kind={kind}>
      {kind !== 'changes' && <p className="text-xs font-medium">{t(kind)}</p>}
      <table className="w-full text-left text-xs">
        <thead className="text-muted-foreground">
          <tr>
            <th scope="col" className="py-1 pr-3 font-medium">
              {t('field')}
            </th>
            {kind !== 'created' && (
              <th scope="col" className="py-1 pr-3 font-medium">
                {t('before')}
              </th>
            )}
            {kind !== 'snapshot' && (
              <th scope="col" className="py-1 font-medium">
                {t('after')}
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.field} className="border-t align-top">
              <th scope="row" className="py-1 pr-3 font-mono font-normal">
                {row.field}
              </th>
              {kind !== 'created' && (
                <td className="py-1 pr-3">
                  <Value
                    value={row.before}
                    className={kind === 'changes' ? 'text-destructive line-through' : undefined}
                  />
                </td>
              )}
              {kind !== 'snapshot' && (
                <td className="py-1">
                  <Value value={row.after} />
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
