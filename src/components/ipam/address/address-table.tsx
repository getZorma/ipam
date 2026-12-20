'use client';

import { type ReactNode, useMemo, useState } from 'react';
import { LayoutGrid, List, Lock, MoreHorizontal, Plus, Search, Wand2 } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { EmptyState } from '@/components/common/states';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { cn } from '@/lib/utils';
import { ADDRESS_STATUSES, type UserType } from '@/server/contracts/enums';
import type { NetworkCapabilities } from '@/server/contracts/networks';
import { useIssueText } from './address-fields';
import { AddressDetailSheet } from './address-detail-sheet';
import {
  BulkEditDialog,
  CreateAddressDialog,
  NextFreeDialog,
  ReleaseConfirmDialog,
} from './address-dialogs';
import { AddressGrid } from './address-grid';
import { AddressStatusBadge } from './address-status';
import { fieldErrorsFromIssues, parseUpdateForm } from './address-form';
import { gridSupported } from './grid-model';
import {
  type AddressCallbacks,
  type AnyAddressDto,
  type AnyAddressView,
  editableSet,
  isStaffAddress,
} from './types';
import { useOutcomeAction } from './use-outcome-action';

export interface AddressTableProps {
  networkId: number;
  networkCidr: string;
  /** Zeilen der Ansicht: belegte Adressen, freie Abschnitte, DHCP-Bänder. */
  view: AnyAddressView;
  capabilities: NetworkCapabilities;
  userType: UserType;
  callbacks: AddressCallbacks;
  /** Verlauf einer Adresse für die Seitenleiste (z. B. `HistoryList`). */
  renderHistory?: (address: AnyAddressDto) => ReactNode;
  /** Link auf „Netz bearbeiten“ (nur Betreiber). */
  editNetworkHref?: string;
  /** Netz-Spalte anzeigen (netzübergreifende Listen, z. B. Einzel-IPs im Portal). */
  showNetwork?: boolean;
  /** Beschriftung je Netz-ID für die Netz-Spalte (Kunden-DTOs tragen nur die Netz-ID). */
  networkLabels?: Readonly<Record<number, string>>;
  /** Basis-Pfad der Netzseiten für die Netz-Spalte (`<basis>/<netz-id>`) – ein String, weil Server-Seiten keine Funktionen an Client-Komponenten übergeben können. */
  networkHrefBase?: string;
  /** Rasteransicht anbieten (IPv4 bis /22). Standard: ja. */
  allowGrid?: boolean;
}

type Dialog =
  | { type: 'create'; address: string; range?: string }
  | { type: 'nextFree' }
  | { type: 'bulk' }
  | { type: 'release'; targets: AnyAddressDto[] }
  | null;

const STATUS_FILTERS = ADDRESS_STATUSES;

/**
 * „Adressen pflegen“: Tabelle mit freien Abschnitten und DHCP-Bändern, Inline-Bearbeitung,
 * Mehrfachauswahl, „Nächste freie IP“ und Rasteransicht (IPv4 bis /22).
 *
 * Reine Komponente: DTOs, `capabilities` und Callbacks kommen als Props – das Kundenportal
 * verwendet sie unverändert. Gateway-Zeilen zeigen ein Schloss und haben keine Zeilenaktionen.
 */
export function AddressTable({
  networkId,
  networkCidr,
  view,
  capabilities,
  userType,
  callbacks,
  renderHistory,
  editNetworkHref,
  showNetwork = false,
  networkLabels,
  networkHrefBase,
  allowGrid = true,
}: AddressTableProps) {
  const t = useTranslations('addresses');
  const issueText = useIssueText();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { run } = useOutcomeAction<AnyAddressDto>({ successMessage: t('toast.updated') });
  const editable = useMemo(
    () => editableSet(capabilities.editableAddressFields),
    [capabilities.editableAddressFields],
  );

  const [mode, setMode] = useState<'list' | 'grid'>('list');
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [editingId, setEditingId] = useState<number | null>(null);
  const [draft, setDraft] = useState<{ hostname: string; description: string }>({
    hostname: '',
    description: '',
  });
  const [draftError, setDraftError] = useState<string | null>(null);
  const [detail, setDetail] = useState<AnyAddressDto | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);

  const refresh = () => {
    setSelected(new Set());
    setEditingId(null);
    router.refresh();
  };

  const canCreate = capabilities.canWriteAddresses && !!callbacks.create;
  const canAllocate = capabilities.canAllocateAddress && !!callbacks.allocate;
  const canRelease = capabilities.canWriteAddresses && !!callbacks.release;
  const canBulk = capabilities.canWriteAddresses && !!callbacks.bulk;
  const canEditRow = (address: AnyAddressDto) =>
    !!callbacks.update &&
    address.status !== 'gateway' &&
    !address.locked &&
    (editable.has('hostname') || editable.has('description'));
  const isSelectable = (address: AnyAddressDto) =>
    canBulk && address.status !== 'gateway' && !address.locked;
  const showGrid = allowGrid && gridSupported(networkCidr);
  const showCustomer = userType === 'staff' && capabilities.canSeeStaffFields;

  const addressRows = view.rows.flatMap((row) => (row.type === 'address' ? [row.address] : []));
  const selectableRows = addressRows.filter(isSelectable);
  const allSelected = selectableRows.length > 0 && selectableRows.every((a) => selected.has(a.id));
  const selectedAddresses = addressRows.filter((a) => selected.has(a.id));

  function toggle(id: number, on: boolean) {
    setSelected((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function updateQuery(key: string, value: string) {
    const params = new URLSearchParams(searchParams.toString());
    if (value) params.set(key, value);
    else params.delete(key);
    params.delete('cursor');
    router.replace(`${pathname}?${params.toString()}`);
  }

  function startEdit(address: AnyAddressDto) {
    setEditingId(address.id);
    setDraft({ hostname: address.hostname ?? '', description: address.description ?? '' });
    setDraftError(null);
  }

  async function saveInline(address: AnyAddressDto) {
    if (!callbacks.update) return;
    const patch: Record<string, string> = {};
    if (editable.has('hostname') && draft.hostname !== (address.hostname ?? ''))
      patch.hostname = draft.hostname;
    if (editable.has('description') && draft.description !== (address.description ?? ''))
      patch.description = draft.description;
    if (Object.keys(patch).length === 0) return setEditingId(null);
    const parsed = parseUpdateForm(patch, userType, address.version);
    if (!parsed.ok) {
      setDraftError(Object.values(parsed.errors)[0] ?? 'invalid_type');
      return;
    }
    const result = await run(() => callbacks.update!({ id: address.id, ...parsed.data }));
    if (result.ok) refresh();
    else setDraftError(Object.values(fieldErrorsFromIssues(result.error.errors ?? []))[0] ?? null);
  }

  const nextHref = (() => {
    if (!view.nextCursor) return null;
    const params = new URLSearchParams(searchParams.toString());
    params.set('cursor', view.nextCursor);
    return `${pathname}?${params.toString()}`;
  })();

  const columnCount = 6 + (showCustomer ? 1 : 0) + (showNetwork ? 1 : 0);
  const base = { networkId, userType, editable, callbacks, onDone: refresh };

  return (
    <div className="flex flex-col gap-3" data-testid="address-table">
      <div className="flex flex-wrap items-center gap-2">
        <form
          role="search"
          className="relative"
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            updateQuery('q', String(data.get('q') ?? '').trim());
          }}
        >
          <Search
            className="pointer-events-none absolute top-1/2 left-2 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            name="q"
            defaultValue={searchParams.get('q') ?? ''}
            placeholder={t('toolbar.search')}
            aria-label={t('toolbar.search')}
            className="w-56 pl-8"
          />
        </form>
        <NativeSelect
          aria-label={t('toolbar.statusFilter')}
          value={searchParams.get('status') ?? ''}
          onChange={(event) => updateQuery('status', event.target.value)}
        >
          <NativeSelectOption value="">{t('toolbar.allStatuses')}</NativeSelectOption>
          {STATUS_FILTERS.map((status) => (
            <NativeSelectOption key={status} value={status}>
              {t(`status.${status}`)}
            </NativeSelectOption>
          ))}
        </NativeSelect>

        <div className="ml-auto flex flex-wrap items-center gap-2">
          {showGrid ? (
            <div className="flex" role="group" aria-label={t('toolbar.viewMode')}>
              <Button
                type="button"
                size="sm"
                variant={mode === 'list' ? 'secondary' : 'outline'}
                aria-pressed={mode === 'list'}
                onClick={() => setMode('list')}
                className="rounded-r-none"
              >
                <List aria-hidden /> {t('toolbar.list')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant={mode === 'grid' ? 'secondary' : 'outline'}
                aria-pressed={mode === 'grid'}
                onClick={() => setMode('grid')}
                className="rounded-l-none"
              >
                <LayoutGrid aria-hidden /> {t('toolbar.grid')}
              </Button>
            </div>
          ) : null}
          {canAllocate ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setDialog({ type: 'nextFree' })}
            >
              <Wand2 aria-hidden /> {t('toolbar.nextFree')}
            </Button>
          ) : null}
          {canCreate ? (
            <Button
              type="button"
              size="sm"
              onClick={() => setDialog({ type: 'create', address: '' })}
            >
              <Plus aria-hidden /> {t('toolbar.create')}
            </Button>
          ) : null}
        </div>
      </div>

      {selected.size > 0 ? (
        <div
          role="region"
          aria-label={t('bulk.region')}
          className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm"
        >
          <span className="font-medium">{t('bulk.selected', { count: selected.size })}</span>
          {canBulk && ['status', 'description', 'staffLocked'].some((f) => editable.has(f)) ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setDialog({ type: 'bulk' })}
            >
              {t('bulk.edit')}
            </Button>
          ) : null}
          {canBulk ? (
            <Button
              type="button"
              size="sm"
              variant="destructive"
              onClick={() => setDialog({ type: 'release', targets: selectedAddresses })}
            >
              {t('bulk.release')}
            </Button>
          ) : null}
          <Button type="button" size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            {t('bulk.clear')}
          </Button>
        </div>
      ) : null}

      {mode === 'grid' && showGrid ? (
        <AddressGrid
          cidr={networkCidr}
          view={view}
          onSelectAddress={(address) => setDetail(address)}
          onSelectFree={canCreate ? (ip) => setDialog({ type: 'create', address: ip }) : null}
        />
      ) : (
        <div className="overflow-x-auto rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-8">
                  {canBulk ? (
                    <Checkbox
                      aria-label={t('table.selectAll')}
                      checked={allSelected}
                      onCheckedChange={(checked) =>
                        setSelected(
                          checked === true ? new Set(selectableRows.map((a) => a.id)) : new Set(),
                        )
                      }
                    />
                  ) : null}
                </TableHead>
                <TableHead>{t('fields.address')}</TableHead>
                <TableHead>{t('fields.status')}</TableHead>
                <TableHead>{t('fields.hostname')}</TableHead>
                <TableHead>{t('fields.description')}</TableHead>
                {showNetwork ? <TableHead>{t('fields.network')}</TableHead> : null}
                {showCustomer ? <TableHead>{t('fields.customer')}</TableHead> : null}
                <TableHead className="w-10">
                  <span className="sr-only">{t('table.actions')}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {view.rows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={columnCount}>
                    <EmptyState title={t('table.empty')} className="border-0" />
                  </TableCell>
                </TableRow>
              ) : null}
              {view.rows.map((row, index) => {
                if (row.type === 'free') {
                  return (
                    <TableRow
                      key={`free-${row.start}`}
                      data-row="free"
                      className="bg-muted/30 text-muted-foreground hover:bg-muted/50"
                    >
                      <TableCell />
                      <TableCell colSpan={columnCount - 2} className="ip-text text-xs">
                        {t('table.free', {
                          start: row.start,
                          end: row.end,
                          count: row.count,
                        })}
                      </TableCell>
                      <TableCell className="text-right">
                        {canCreate ? (
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            onClick={() =>
                              setDialog({
                                type: 'create',
                                address: row.start,
                                range: `${row.start}–${row.end}`,
                              })
                            }
                          >
                            {t('table.assign')}
                          </Button>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  );
                }
                if (row.type === 'dhcp_range') {
                  return (
                    <TableRow
                      key={`dhcp-${row.rangeId}-${index}`}
                      data-row="dhcp"
                      className="bg-sky-500/10 hover:bg-sky-500/15"
                    >
                      <TableCell />
                      <TableCell colSpan={columnCount - 1} className="text-xs">
                        <span className="font-medium">{t('table.dhcpBand')}</span>{' '}
                        <span className="ip-text">
                          {row.start}–{row.end}
                        </span>{' '}
                        ({row.count}){row.description ? ` · ${row.description}` : ''}
                      </TableCell>
                    </TableRow>
                  );
                }

                const address = row.address;
                const isGateway = address.status === 'gateway';
                const editing = editingId === address.id;
                const staffRow = isStaffAddress(address) ? address : null;
                return (
                  <TableRow
                    key={`address-${address.id}`}
                    data-row={isGateway ? 'gateway' : 'address'}
                    data-state={selected.has(address.id) ? 'selected' : undefined}
                  >
                    <TableCell>
                      {isSelectable(address) ? (
                        <Checkbox
                          aria-label={t('table.select', { address: address.address })}
                          checked={selected.has(address.id)}
                          onCheckedChange={(checked) => toggle(address.id, checked === true)}
                        />
                      ) : null}
                    </TableCell>
                    <TableCell className="ip-text">
                      <span className="inline-flex items-center gap-1.5">
                        {isGateway ? (
                          <Lock
                            className="size-3.5 text-violet-600 dark:text-violet-300"
                            aria-label={t('table.gatewayLocked')}
                            role="img"
                          />
                        ) : address.locked || staffRow?.staffLocked ? (
                          <Lock
                            className="size-3.5 text-muted-foreground"
                            aria-label={t('table.locked')}
                            role="img"
                          />
                        ) : null}
                        {address.address}
                      </span>
                    </TableCell>
                    <TableCell>
                      <AddressStatusBadge status={address.status} />
                      {isGateway && address.gatewayRole ? (
                        <span className="ml-1.5 text-xs text-muted-foreground">
                          {t(`gatewayRole.${address.gatewayRole}`)}
                        </span>
                      ) : null}
                    </TableCell>
                    {editing ? (
                      <TableCell colSpan={2}>
                        <form
                          className="flex flex-wrap items-center gap-2"
                          onSubmit={(event) => {
                            event.preventDefault();
                            void saveInline(address);
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'Escape') setEditingId(null);
                          }}
                        >
                          <Input
                            aria-label={t('fields.hostname')}
                            value={draft.hostname}
                            disabled={!editable.has('hostname')}
                            autoFocus
                            className="h-7 w-48"
                            aria-invalid={!!draftError}
                            onChange={(event) =>
                              setDraft({ ...draft, hostname: event.target.value })
                            }
                          />
                          <Input
                            aria-label={t('fields.description')}
                            value={draft.description}
                            disabled={!editable.has('description')}
                            className="h-7 w-56"
                            onChange={(event) =>
                              setDraft({ ...draft, description: event.target.value })
                            }
                          />
                          <Button type="submit" size="xs">
                            {t('actions.save')}
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            onClick={() => setEditingId(null)}
                          >
                            {t('actions.cancel')}
                          </Button>
                          {draftError ? (
                            <span role="alert" className="text-xs text-destructive">
                              {issueText(draftError)}
                            </span>
                          ) : null}
                        </form>
                      </TableCell>
                    ) : (
                      <>
                        <TableCell>{address.hostname}</TableCell>
                        <TableCell className="max-w-64 truncate text-muted-foreground">
                          {address.description}
                        </TableCell>
                      </>
                    )}
                    {showNetwork ? (
                      <TableCell className="ip-text text-xs">
                        {(() => {
                          const label = staffRow?.networkCidr ?? networkLabels?.[address.networkId];
                          if (!label) return null;
                          return networkHrefBase ? (
                            <Link
                              href={`${networkHrefBase}/${address.networkId}`}
                              className="hover:underline"
                            >
                              {label}
                            </Link>
                          ) : (
                            label
                          );
                        })()}
                      </TableCell>
                    ) : null}
                    {showCustomer ? <TableCell>{staffRow?.customer?.label}</TableCell> : null}
                    <TableCell className="text-right">
                      {isGateway ? null : (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              aria-label={t('table.rowActions', { address: address.address })}
                            >
                              <MoreHorizontal aria-hidden />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onSelect={() => setDetail(address)}>
                              {t('table.details')}
                            </DropdownMenuItem>
                            {canEditRow(address) ? (
                              <DropdownMenuItem onSelect={() => startEdit(address)}>
                                {t('table.edit')}
                              </DropdownMenuItem>
                            ) : null}
                            {canRelease && !address.locked ? (
                              <>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                  variant="destructive"
                                  onSelect={() =>
                                    setDialog({ type: 'release', targets: [address] })
                                  }
                                >
                                  {t('table.release')}
                                </DropdownMenuItem>
                              </>
                            ) : null}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      {nextHref ? (
        <div className={cn('flex justify-center')}>
          <Button asChild variant="outline" size="sm">
            <Link href={nextHref}>{t('table.more')}</Link>
          </Button>
        </div>
      ) : null}

      <AddressDetailSheet
        address={detail}
        onOpenChange={(open) => !open && setDetail(null)}
        userType={userType}
        editable={editable}
        callbacks={callbacks}
        onDone={refresh}
        history={detail && renderHistory ? renderHistory(detail) : undefined}
        editNetworkHref={editNetworkHref}
      />
      {/* Dialoge werden nur bei Bedarf eingehängt – so startet jeder mit frischem Zustand. */}
      {dialog?.type === 'create' ? (
        <CreateAddressDialog
          {...base}
          open
          onOpenChange={(open) => !open && setDialog(null)}
          initialAddress={dialog.address}
          range={dialog.range}
        />
      ) : null}
      {dialog?.type === 'nextFree' ? (
        <NextFreeDialog {...base} open onOpenChange={(open) => !open && setDialog(null)} />
      ) : null}
      {dialog?.type === 'bulk' ? (
        <BulkEditDialog
          {...base}
          open
          onOpenChange={(open) => !open && setDialog(null)}
          ids={[...selected]}
        />
      ) : null}
      {dialog?.type === 'release' ? (
        <ReleaseConfirmDialog
          open
          onOpenChange={(open) => !open && setDialog(null)}
          targets={dialog.targets}
          callbacks={callbacks}
          onDone={refresh}
        />
      ) : null}
    </div>
  );
}
