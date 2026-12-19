'use client';

import { Lock } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { STATUS_CELL_CLASS } from './address-status';
import { type GridCell, buildGrid } from './grid-model';
import type { AnyAddressDto, AnyAddressView } from './types';

interface Props {
  cidr: string;
  view: AnyAddressView;
  /** Zelle einer belegten Adresse (öffnet die Seitenleiste). */
  onSelectAddress: (address: AnyAddressDto) => void;
  /** Freie Adresse (öffnet „Vergeben“); `null` ⇒ nicht anklickbar. */
  onSelectFree?: ((ip: string) => void) | null;
}

const COLUMNS = 16;

/** Rasteransicht (IPv4 bis /22): eine Zelle je Adresse, Farbe = Status. */
export function AddressGrid({ cidr, view, onSelectAddress, onSelectFree }: Props) {
  const t = useTranslations('addresses');
  const cells = buildGrid(cidr, view);
  const truncated = view.nextCursor !== null;

  const label = (cell: GridCell): string => {
    switch (cell.kind) {
      case 'address':
        return `${cell.ip}: ${t(`status.${cell.status}`)}${cell.address.hostname ? ` – ${cell.address.hostname}` : ''}`;
      case 'free':
        return `${cell.ip}: ${t('grid.free')}`;
      case 'dhcp':
        return `${cell.ip}: ${t('status.dhcp')}${cell.description ? ` – ${cell.description}` : ''}`;
      case 'unusable':
        return `${cell.ip}: ${t('grid.unusable')}`;
      default:
        return `${cell.ip}: ${t('grid.unknown')}`;
    }
  };

  const rows: GridCell[][] = [];
  for (let i = 0; i < cells.length; i += COLUMNS) rows.push(cells.slice(i, i + COLUMNS));

  return (
    <div className="grid gap-3" data-testid="address-grid">
      <ul className="flex flex-wrap gap-3 text-xs" aria-label={t('grid.legend')}>
        {(['assigned', 'reserved', 'dhcp', 'gateway', 'free'] as const).map((key) => (
          <li key={key} className="flex items-center gap-1.5">
            <span
              className={cn('inline-block size-3 rounded-sm', STATUS_CELL_CLASS[key])}
              aria-hidden
            />
            {key === 'free' ? t('grid.free') : t(`status.${key}`)}
          </li>
        ))}
      </ul>
      {truncated ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t('grid.truncated')}
        </p>
      ) : null}
      <div className="grid gap-1 overflow-x-auto">
        {rows.map((row, index) => (
          <div key={index} className="flex items-center gap-1">
            <span className="w-24 shrink-0 font-mono text-[11px] text-muted-foreground">
              {row[0]?.ip.replace(/\.\d+$/, '.')}
            </span>
            <div className="flex gap-1" role="group" aria-label={`${row[0]?.ip}`}>
              {row.map((cell) => {
                const last = cell.ip.slice(cell.ip.lastIndexOf('.') + 1);
                const key: keyof typeof STATUS_CELL_CLASS =
                  cell.kind === 'address'
                    ? cell.status
                    : cell.kind === 'free'
                      ? 'free'
                      : cell.kind === 'dhcp'
                        ? 'dhcp'
                        : 'unusable';
                const clickable =
                  cell.kind === 'address' || (cell.kind === 'free' && onSelectFree != null);
                return (
                  <button
                    key={cell.ip}
                    type="button"
                    title={label(cell)}
                    aria-label={label(cell)}
                    data-kind={cell.kind}
                    disabled={!clickable}
                    onClick={() => {
                      if (cell.kind === 'address') onSelectAddress(cell.address);
                      else if (cell.kind === 'free') onSelectFree?.(cell.ip);
                    }}
                    className={cn(
                      'relative flex size-7 items-center justify-center rounded-sm font-mono text-[10px] transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-default',
                      STATUS_CELL_CLASS[key],
                      cell.kind === 'unknown' && 'border border-dashed bg-transparent',
                    )}
                  >
                    {cell.kind === 'address' && cell.status === 'gateway' ? (
                      <Lock className="size-3" aria-hidden />
                    ) : (
                      last
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
