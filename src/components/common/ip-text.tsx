import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

/** IP-Adresse, CIDR oder MAC im Fließtext oder in Tabellen: Festbreite, tabellarische Ziffern. */
export function IpText({ className, ...props }: ComponentProps<'span'>) {
  return <span className={cn('ip-text whitespace-nowrap', className)} {...props} />;
}
