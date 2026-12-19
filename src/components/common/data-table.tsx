'use client';

/**
 * DataTable (AP-05): dichte, tastaturbedienbare Tabelle auf TanStack Table v9 mit
 *  - Keyset-Paginierung („Weitere laden“, die Seiten werden angehängt – `Page<T>.nextCursor`),
 *  - optionaler Virtualisierung (TanStack Virtual) für lange Listen wie Adresstabellen,
 *  - Sortierung der geladenen Zeilen, Mehrfachauswahl, Zeilenaktivierung,
 *  - Lade-, Leer- und Fehlerzustand.
 *
 * Die Tabelle kennt weder Services noch Server Actions: Daten, Spalten und Callbacks kommen als
 * Props. Spalten definiert man mit `createDataTableColumns<Zeile>()`.
 */
import {
  type ColumnDef,
  type RowData,
  type RowSelectionState,
  type SortingState,
  type Updater,
  createColumnHelper,
  createSortedRowModel,
  metaHelper,
  rowSelectionFeature,
  rowSortingFeature,
  sortFn_alphanumeric,
  sortFn_basic,
  sortFn_datetime,
  sortFn_text,
  tableFeatures,
  useTable,
} from '@tanstack/react-table';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowDown, ArrowUp, ChevronsUpDown } from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';
import type { ProblemDetails } from '@/server/contracts/problem';
import { EmptyState, ErrorState, InlineSpinner, LoadingState } from './states';

/** Layout-Hinweise je Spalte (`meta` der Spaltendefinition). */
interface DataTableColumnMeta {
  /** Klassen für Kopf- und Datenzellen, z. B. `w-32`. */
  className?: string;
  /** Rechtsbündig (Zahlen). */
  align?: 'start' | 'end';
}

const dataTableFeatures = tableFeatures({
  rowSortingFeature,
  rowSelectionFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: {
    alphanumeric: sortFn_alphanumeric,
    basic: sortFn_basic,
    datetime: sortFn_datetime,
    text: sortFn_text,
  },
  columnMeta: metaHelper<DataTableColumnMeta>(),
});

export type DataTableFeatures = typeof dataTableFeatures;
export type DataTableColumn<T extends RowData> = ColumnDef<DataTableFeatures, T>;

/** Spaltenhelfer mit festem Feature-Satz: `const col = createDataTableColumns<Zeile>()`. */
export const createDataTableColumns = <T extends RowData>() =>
  createColumnHelper<DataTableFeatures, T>();

export type { RowSelectionState, SortingState };

export interface DataTableProps<T extends RowData> {
  data: readonly T[];
  columns: DataTableColumn<T>[];
  /** Stabile Zeilen-ID (nie der Index) – Grundlage von Auswahl und Schlüsseln. */
  getRowId: (row: T) => string;
  /** Zugänglicher Name der Tabelle (Pflicht, wird zum `aria-label`). */
  caption: string;
  /** Erstes Laden: Skeleton statt Leerzustand. */
  isLoading?: boolean;
  /** Fehler beim Laden: zeigt `ErrorState` statt der Tabelle. */
  error?: ProblemDetails | null;
  onRetry?: () => void;
  emptyState?: ReactNode;
  /** Keyset-Paginierung: weitere Seiten werden angefordert und vom Aufrufer angehängt. */
  pagination?: { hasMore: boolean; loading?: boolean; onLoadMore: () => void };
  /** Mehrfachauswahl (kontrolliert); zeigt eine Checkbox-Spalte. */
  selection?: { value: RowSelectionState; onChange: (next: RowSelectionState) => void };
  /** Zeile per Klick oder Enter/Leertaste auslösen (Links und Schaltflächen in Zellen bleiben unberührt). */
  onRowActivate?: (row: T) => void;
  /** Virtualisierung: feste Höhe des Scrollbereichs in px und Zeilenhöhe. */
  virtualized?: { height: number; rowHeight?: number };
  /** Zusatzklassen je Zeile (z. B. Gateway-Zeilen, freie Abschnitte). */
  rowClassName?: (row: T) => string | undefined;
  /** Zeile nicht auswählbar machen (z. B. Gateways). */
  isRowSelectable?: (row: T) => boolean;
  /** Spaltensortierung der geladenen Zeilen ermöglichen (Standard: an, je Spalte abschaltbar). */
  sortable?: boolean;
  /** Anfangssortierung. */
  initialSorting?: SortingState;
  /** Inhalt über der Tabelle, z. B. Filter und Massenaktionen. */
  toolbar?: ReactNode;
  className?: string;
}

const DEFAULT_ROW_HEIGHT = 34;
const INTERACTIVE = 'a,button,input,select,textarea,[role=checkbox],[role=menuitem],label';

export function DataTable<T extends RowData>({
  data,
  columns,
  getRowId,
  caption,
  isLoading,
  error,
  onRetry,
  emptyState,
  pagination,
  selection,
  onRowActivate,
  virtualized,
  rowClassName,
  isRowSelectable,
  sortable = true,
  initialSorting,
  toolbar,
  className,
}: DataTableProps<T>) {
  const t = useTranslations('common.table');
  const [sorting, setSorting] = useState<SortingState>(initialSorting ?? []);
  const scrollRef = useRef<HTMLDivElement>(null);

  const allColumns = useSelectionColumns(columns, !!selection, t('selectAll'), t('selectRow'));

  const table = useTable({
    features: dataTableFeatures,
    columns: allColumns,
    data: data as T[],
    getRowId,
    enableSorting: sortable,
    enableRowSelection: (row) => (isRowSelectable ? isRowSelectable(row.original) : true),
    state: { sorting, ...(selection ? { rowSelection: selection.value } : {}) },
    onSortingChange: (updater: Updater<SortingState>) =>
      setSorting((old) => (typeof updater === 'function' ? updater(old) : updater)),
    onRowSelectionChange: (updater: Updater<RowSelectionState>) => {
      if (!selection) return;
      selection.onChange(typeof updater === 'function' ? updater(selection.value) : updater);
    },
  });

  const rows = table.getRowModel().rows;
  const rowHeight = virtualized?.rowHeight ?? DEFAULT_ROW_HEIGHT;
  // eslint-disable-next-line react-hooks/incompatible-library -- bewusst: nur die Zeilenliste hängt daran
  const virtualizer = useVirtualizer({
    count: virtualized ? rows.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    getItemKey: (index) => rows[index]?.id ?? index,
    overscan: 12,
  });

  const activate = useCallback(
    (row: T) => (event: MouseEvent | KeyboardEvent) => {
      if (!onRowActivate) return;
      if (event.type === 'keydown') {
        const key = (event as KeyboardEvent).key;
        if (key !== 'Enter' && key !== ' ') return;
        if ((event.target as HTMLElement).closest(INTERACTIVE)) return;
        event.preventDefault();
      } else if ((event.target as HTMLElement).closest(INTERACTIVE)) {
        return;
      }
      onRowActivate(row);
    },
    [onRowActivate],
  );

  if (error) return <ErrorState error={error} onRetry={onRetry} />;
  if (isLoading && data.length === 0) return <LoadingState label={t('loading')} />;

  const visibleRows = virtualized
    ? virtualizer.getVirtualItems().map((item) => rows[item.index]!)
    : rows;
  const virtualItems = virtualized ? virtualizer.getVirtualItems() : [];
  const paddingTop = virtualItems.length > 0 ? virtualItems[0]!.start : 0;
  const paddingBottom =
    virtualItems.length > 0
      ? virtualizer.getTotalSize() - virtualItems[virtualItems.length - 1]!.end
      : 0;
  const columnCount = allColumns.length;
  const selectedCount = selection ? Object.values(selection.value).filter(Boolean).length : 0;

  const body =
    rows.length === 0 ? (
      <tr>
        <td colSpan={columnCount} className="p-0">
          {emptyState ?? <EmptyState title={t('empty')} className="border-0" />}
        </td>
      </tr>
    ) : (
      <>
        {paddingTop > 0 ? (
          <tr aria-hidden>
            <td colSpan={columnCount} style={{ height: paddingTop, padding: 0 }} />
          </tr>
        ) : null}
        {visibleRows.map((row) => {
          const original = row.original;
          const extra = rowClassName?.(original);
          return (
            <tr
              key={row.id}
              data-index={virtualized ? rows.indexOf(row) : undefined}
              data-state={row.getIsSelected() ? 'selected' : undefined}
              tabIndex={onRowActivate ? 0 : undefined}
              onClick={onRowActivate ? activate(original) : undefined}
              onKeyDown={onRowActivate ? activate(original) : undefined}
              style={virtualized ? { height: rowHeight } : undefined}
              className={cn(
                'border-b border-gridline transition-colors hover:bg-accent/60 data-[state=selected]:bg-accent',
                onRowActivate &&
                  'cursor-pointer focus-visible:bg-accent focus-visible:outline-offset-[-2px]',
                extra,
              )}
            >
              {row.getAllCells().map((cell) => {
                const meta = cell.column.columnDef.meta as DataTableColumnMeta | undefined;
                return (
                  <td
                    key={cell.id}
                    className={cn(
                      'px-2.5 py-1 align-middle',
                      meta?.align === 'end' && 'tabular text-right',
                      meta?.className,
                    )}
                  >
                    <table.FlexRender cell={cell} />
                  </td>
                );
              })}
            </tr>
          );
        })}
        {paddingBottom > 0 ? (
          <tr aria-hidden>
            <td colSpan={columnCount} style={{ height: paddingBottom, padding: 0 }} />
          </tr>
        ) : null}
      </>
    );

  return (
    <div className={cn('flex flex-col gap-2', className)} data-slot="data-table">
      {toolbar || selectedCount > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          {toolbar}
          {selectedCount > 0 ? (
            <span className="ml-auto text-sm text-muted-foreground" aria-live="polite">
              {t('selected', { count: selectedCount })}
            </span>
          ) : null}
        </div>
      ) : null}
      <div
        ref={scrollRef}
        className="relative overflow-auto rounded-lg border bg-card"
        style={virtualized ? { height: virtualized.height } : undefined}
        // Ein scrollbarer Bereich muss per Tastatur erreichbar sein.
        tabIndex={virtualized ? 0 : undefined}
        role={virtualized ? 'region' : undefined}
        aria-label={virtualized ? caption : undefined}
      >
        <table className="w-full caption-bottom border-collapse text-sm" aria-label={caption}>
          <thead className="sticky top-0 z-[1] bg-surface">
            {table.getHeaderGroups().map((group) => (
              <tr key={group.id} className="border-b">
                {group.headers.map((header) => {
                  const meta = header.column.columnDef.meta as DataTableColumnMeta | undefined;
                  const canSort = header.column.getCanSort();
                  const sorted = header.column.getIsSorted();
                  return (
                    <th
                      key={header.id}
                      scope="col"
                      aria-sort={
                        sorted === 'asc'
                          ? 'ascending'
                          : sorted === 'desc'
                            ? 'descending'
                            : undefined
                      }
                      className={cn(
                        'h-9 px-2.5 text-left align-middle text-xs font-medium tracking-wide whitespace-nowrap text-muted-foreground uppercase',
                        meta?.align === 'end' && 'text-right',
                        meta?.className,
                      )}
                    >
                      {header.isPlaceholder ? null : canSort ? (
                        <Button
                          variant="ghost"
                          size="xs"
                          className={cn(
                            '-mx-2 h-7 gap-1 px-2 text-xs tracking-wide uppercase',
                            sorted && 'text-foreground',
                          )}
                          onClick={header.column.getToggleSortingHandler()}
                          title={sorted === 'asc' ? t('sortDescending') : t('sortAscending')}
                        >
                          <table.FlexRender header={header} />
                          {sorted === 'asc' ? (
                            <ArrowUp aria-hidden />
                          ) : sorted === 'desc' ? (
                            <ArrowDown aria-hidden />
                          ) : (
                            <ChevronsUpDown aria-hidden className="opacity-40" />
                          )}
                        </Button>
                      ) : (
                        <table.FlexRender header={header} />
                      )}
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody>{body}</tbody>
        </table>
      </div>
      <div className="flex min-h-7 items-center justify-between gap-2 text-xs text-muted-foreground">
        <span aria-live="polite">{t('loaded', { count: data.length })}</span>
        {pagination ? (
          pagination.hasMore ? (
            pagination.loading ? (
              <InlineSpinner label={t('loadingMore')} />
            ) : (
              <Button variant="outline" size="sm" onClick={pagination.onLoadMore}>
                {t('loadMore')}
              </Button>
            )
          ) : data.length > 0 ? (
            <span>{t('endOfList')}</span>
          ) : null
        ) : null}
      </div>
    </div>
  );
}

/**
 * Hängt bei aktiver Auswahl eine Checkbox-Spalte vorne an. Nur neu erzeugt, wenn sich die
 * Spaltenliste, die Aktivierung oder die Texte ändern (TanStack verwirft sonst seine Modelle) –
 * Aufrufer reichen deshalb eine stabile `columns`-Liste (Modulkonstante oder `useMemo`) durch.
 */
function useSelectionColumns<T extends RowData>(
  columns: DataTableColumn<T>[],
  enabled: boolean,
  selectAllLabel: string,
  selectRowLabel: string,
): DataTableColumn<T>[] {
  return useMemo(() => {
    if (!enabled) return columns;
    const selectColumn: DataTableColumn<T> = {
      id: '_select',
      enableSorting: false,
      meta: { className: 'w-9' },
      header: ({ table }) => (
        <Checkbox
          aria-label={selectAllLabel}
          checked={
            table.getIsAllRowsSelected()
              ? true
              : table.getIsSomeRowsSelected()
                ? 'indeterminate'
                : false
          }
          onCheckedChange={(value) => table.toggleAllRowsSelected(!!value)}
        />
      ),
      cell: ({ row }) => (
        <Checkbox
          aria-label={selectRowLabel}
          checked={row.getIsSelected()}
          disabled={!row.getCanSelect()}
          onCheckedChange={(value) => row.toggleSelected(!!value)}
        />
      ),
    };
    return [selectColumn, ...columns];
  }, [columns, enabled, selectAllLabel, selectRowLabel]);
}
