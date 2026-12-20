import { ShieldCheck, ShieldOff, TriangleAlert } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import type { CustomerStaffDto } from '@/server/contracts/customers';

/** Kopf der Kundendetailseite: Status, Kontakt, 2FA-Erzwingung, interne Notiz (nur Betreiber). */
export function CustomerSummary({ customer }: { customer: CustomerStaffDto }) {
  const t = useTranslations('customers');
  return (
    <div className="grid gap-3">
      {customer.status === 'suspended' && !customer.deletedAt ? (
        <Alert variant="destructive">
          <TriangleAlert aria-hidden />
          <AlertDescription>{t('summary.suspendedNotice')}</AlertDescription>
        </Alert>
      ) : null}
      {customer.deletedAt ? (
        <Alert>
          <AlertDescription>{t('summary.deletedNotice')}</AlertDescription>
        </Alert>
      ) : null}
      <Card>
        <CardContent className="grid gap-4 text-sm md:grid-cols-3">
          <div className="grid gap-1">
            <span className="text-xs font-medium text-muted-foreground uppercase">
              {t('fields.status')}
            </span>
            <span>
              <Badge variant={customer.status === 'suspended' ? 'destructive' : 'outline'}>
                {t(`status.${customer.status}`)}
              </Badge>
            </span>
          </div>
          <div className="grid gap-1">
            <span className="text-xs font-medium text-muted-foreground uppercase">
              {t('fields.contactEmail')}
            </span>
            <span>
              {customer.contactEmail ?? (
                <span className="text-muted-foreground">{t('summary.noContact')}</span>
              )}
            </span>
          </div>
          <div className="grid gap-1">
            <span className="text-xs font-medium text-muted-foreground uppercase">
              {t('columns.require2fa')}
            </span>
            <span className="inline-flex items-center gap-1.5">
              {customer.require2fa ? (
                <ShieldCheck className="size-4" aria-hidden />
              ) : (
                <ShieldOff className="size-4 text-muted-foreground" aria-hidden />
              )}
              {customer.require2fa ? t('summary.twoFactorOn') : t('summary.twoFactorOff')}
            </span>
          </div>
          <div className="grid gap-1 md:col-span-3">
            <span className="text-xs font-medium text-muted-foreground uppercase">
              {t('fields.internalNote')}
            </span>
            <span className="whitespace-pre-wrap">
              {customer.internalNote ?? (
                <span className="text-muted-foreground">{t('summary.noNote')}</span>
              )}
            </span>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
