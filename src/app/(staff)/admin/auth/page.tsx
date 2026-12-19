import { AlertTriangle, ShieldCheck } from 'lucide-react';
import { getFormatter, getTranslations } from 'next-intl/server';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { requireStaffPage } from '@/server/authz/actor';
import { can } from '@/server/authz/can';
import { entraService } from '@/server/auth/entra-service';
import type { CustomerCustomerDto } from '@/server/contracts/customers';
import type { SiteRef } from '@/server/contracts/sites';
import { NotImplementedError } from '@/server/errors';
import { mockCustomers, mockSites } from '@/server/mocks/fixtures';
import { withMockFallback } from '@/server/mocks/fallback';
import { customerService, siteService } from '@/server/services';
import { MappingTable } from './_components/mapping-table';
import { ProviderForm } from './_components/provider-form';

export const dynamic = 'force-dynamic';

export async function generateMetadata() {
  const t = await getTranslations('adminAuth');
  return { title: t('title') };
}

const WARN_DAYS = 30;

/** Tage bis zum Ablauf des Client-Secrets (negativ = abgelaufen). */
function daysUntil(date: Date, now = new Date()): number {
  return (date.getTime() - now.getTime()) / 86_400_000;
}

/** Auswahllisten für Scopes; ohne Stammdaten-Service (noch nicht gemergt) bleibt die ID-Eingabe. */
async function scopeOptions(actor: Awaited<ReturnType<typeof requireStaffPage>>) {
  const safe = async <T,>(fn: () => Promise<T[]>): Promise<T[] | null> => {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof NotImplementedError) return null;
      throw error;
    }
  };
  const [sites, customers] = await Promise.all([
    safe<SiteRef>(() =>
      withMockFallback(
        () => siteService.listAll(actor),
        () => mockSites.map((s) => ({ id: s.id, code: s.code, name: s.name })),
      ),
    ),
    safe<CustomerCustomerDto>(() =>
      withMockFallback(
        () => customerService.listAll(actor),
        () => mockCustomers.map((c) => ({ id: c.id, customerNo: c.customerNo, name: c.name })),
      ),
    ),
  ]);
  return { sites, customers };
}

export default async function AdminAuthPage() {
  const actor = await requireStaffPage();
  const t = await getTranslations('adminAuth');
  if (!can(actor, 'system.settings')) {
    return (
      <section className="flex flex-col gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
        <p className="text-sm text-muted-foreground">{t('forbidden')}</p>
      </section>
    );
  }

  const [provider, mappings, options] = await Promise.all([
    entraService.getProvider(actor),
    entraService.listMappings(actor),
    scopeOptions(actor),
  ]);
  const format = await getFormatter();
  const expiresAt = provider.secretExpiresAt ? new Date(provider.secretExpiresAt) : null;
  const daysLeft = expiresAt ? daysUntil(expiresAt) : null;

  return (
    <section className="flex max-w-4xl flex-col gap-6">
      <header className="flex flex-col gap-2">
        <div className="flex items-center gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
          <Badge variant={provider.enabled ? 'default' : 'secondary'} data-testid="entra-status">
            {!provider.configured
              ? t('status.notConfigured')
              : provider.enabled
                ? t('status.enabled')
                : t('status.disabled')}
          </Badge>
        </div>
        <p className="text-sm text-muted-foreground">{t('description')}</p>
      </header>

      {expiresAt && daysLeft !== null && daysLeft <= WARN_DAYS ? (
        <Alert variant={daysLeft < 0 ? 'destructive' : 'default'} data-testid="secret-warning">
          <AlertTriangle />
          <AlertTitle>
            {daysLeft < 0 ? t('secretWarning.expiredTitle') : t('secretWarning.title')}
          </AlertTitle>
          <AlertDescription>
            {t(daysLeft < 0 ? 'secretWarning.expiredDescription' : 'secretWarning.description', {
              date: format.dateTime(expiresAt, { dateStyle: 'medium' }),
            })}
          </AlertDescription>
        </Alert>
      ) : null}

      <ProviderForm provider={provider} />

      <MappingTable mappings={mappings} sites={options.sites} customers={options.customers} />

      <Alert>
        <ShieldCheck />
        <AlertTitle>{t('help.title')}</AlertTitle>
        <AlertDescription>
          <ol className="list-decimal pl-4">
            {(['1', '2', '3', '4', '5'] as const).map((step) => (
              <li key={step}>{t(`help.steps.${step}`)}</li>
            ))}
          </ol>
        </AlertDescription>
      </Alert>
    </section>
  );
}
