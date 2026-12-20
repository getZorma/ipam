'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { ACTIVE_CUSTOMER_COOKIE } from './active-customer';

export interface CustomerSwitcherSelectProps {
  customers: readonly { id: number; customerNo: string; name: string }[];
  activeId: number;
}

/** Auswahl des aktiven Kunden; schreibt das Cookie und lädt die Seite neu. */
export function CustomerSwitcherSelect({ customers, activeId }: CustomerSwitcherSelectProps) {
  const t = useTranslations('portal.switcher');
  const router = useRouter();

  function select(value: string) {
    const secure = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${ACTIVE_CUSTOMER_COOKIE}=${encodeURIComponent(value)}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
    router.refresh();
  }

  return (
    <div className="flex items-center gap-2">
      <Label htmlFor="customer-switcher" className="text-sm text-muted-foreground">
        {t('label')}
      </Label>
      <NativeSelect
        id="customer-switcher"
        value={String(activeId)}
        onChange={(event) => select(event.target.value)}
      >
        {customers.map((customer) => (
          <NativeSelectOption key={customer.id} value={String(customer.id)}>
            {customer.name} ({customer.customerNo})
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  );
}
