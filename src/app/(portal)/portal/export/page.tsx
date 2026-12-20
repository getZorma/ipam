import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/common/page-header';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { requirePortalPage } from '@/server/authz/actor';
import { getActiveCustomerId } from '../_lib/load';

export async function generateMetadata() {
  const t = await getTranslations('portal.export');
  return { title: t('title') };
}

/**
 * CSV-Export der eigenen Daten: ein GET-Formular auf die REST-Route
 * (`GET /api/v1/export/[id]`, Recht `export.csv`), je Knopf ein Ziel (`formAction`). Der Umfang
 * ergibt sich serverseitig aus der Sichtbarkeit; `customerId` wählt bei Resellern den Kunden.
 */
export default async function Page() {
  const t = await getTranslations('portal.export');
  const actor = await requirePortalPage();
  const customerId = await getActiveCustomerId(actor);
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t('title')} description={t('description')} />
      <form method="get" className="grid max-w-md gap-4" data-testid="export-form">
        <input type="hidden" name="customerId" value={customerId} />
        <div className="grid gap-1.5">
          <Label htmlFor="export-delimiter">{t('delimiter')}</Label>
          <NativeSelect id="export-delimiter" name="delimiter" defaultValue=";" className="w-full">
            <NativeSelectOption value=";">{t('semicolon')}</NativeSelectOption>
            <NativeSelectOption value=",">{t('comma')}</NativeSelectOption>
          </NativeSelect>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" formAction="/api/v1/export/addresses.csv">
            {t('downloadAddresses')}
          </Button>
          <Button type="submit" variant="outline" formAction="/api/v1/export/prefixes.csv">
            {t('downloadPrefixes')}
          </Button>
        </div>
      </form>
    </div>
  );
}
