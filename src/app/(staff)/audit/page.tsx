import { ShieldAlert } from 'lucide-react';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { AuditTable } from '@/components/ipam/history';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { requireStaffPage } from '@/server/authz/actor';
import { can } from '@/server/authz/can';
import { AUDIT_ENTITY_TYPES, type AuditQuery, auditQuerySchema } from '@/server/contracts/audit';
import type { AuditStaffDto } from '@/server/contracts/audit';
import type { Page as ResultPage } from '@/server/contracts/common';
import { isAppError } from '@/server/errors';
import { auditService } from '@/server/services';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('audit');
  return { title: t('title') };
}

/** Felder des Filterformulars (Query-String der Seite). */
const FILTER_FIELDS = [
  'q',
  'action',
  'entityType',
  'entityId',
  'actorUserId',
  'customerId',
  'siteId',
  'from',
  'to',
] as const;
type FilterField = (typeof FILTER_FIELDS)[number];
type FilterValues = Partial<Record<FilterField, string>>;

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function first(value: string | string[] | undefined): string | undefined {
  const v = Array.isArray(value) ? value[0] : value;
  const trimmed = v?.trim();
  return trimmed ? trimmed : undefined;
}

/** Formularwerte → Service-Query (Datumsfelder als ganzer Tag in UTC). */
function toQuery(values: FilterValues, cursor: string | undefined) {
  const input: Record<string, string> = {};
  for (const field of FILTER_FIELDS) {
    const value = values[field];
    if (value === undefined) continue;
    if (field === 'from' && DATE_ONLY.test(value)) input.from = `${value}T00:00:00.000Z`;
    else if (field === 'to' && DATE_ONLY.test(value)) input.to = `${value}T23:59:59.999Z`;
    else input[field] = value;
  }
  if (cursor) input.cursor = cursor;
  return auditQuerySchema.safeParse(input);
}

function hrefWith(values: FilterValues, cursor?: string | null): string {
  const params = new URLSearchParams();
  for (const field of FILTER_FIELDS) {
    const value = values[field];
    if (value !== undefined) params.set(field, value);
  }
  if (cursor) params.set('cursor', cursor);
  const qs = params.toString();
  return qs ? `/audit?${qs}` : '/audit';
}

export default async function AuditPage({ searchParams }: PageProps<'/audit'>) {
  const actor = await requireStaffPage();
  const t = await getTranslations('audit');

  if (!can(actor, 'audit.read')) {
    return (
      <section className="flex flex-col gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <ShieldAlert className="size-4" aria-hidden />
          {t('forbidden')}
        </p>
      </section>
    );
  }

  const raw = await searchParams;
  const values: FilterValues = {};
  for (const field of FILTER_FIELDS) values[field] = first(raw[field]);
  const cursor = first(raw.cursor);

  const parsed = toQuery(values, cursor);
  let invalid = !parsed.success;
  const fallback: AuditQuery = auditQuerySchema.parse({});
  let page: ResultPage<AuditStaffDto>;
  try {
    page = await auditService.search(actor, parsed.success ? parsed.data : fallback);
  } catch (error) {
    if (!isAppError(error) || error.status !== 400) throw error;
    invalid = true;
    page = await auditService.search(actor, fallback);
  }

  return (
    <section className="flex flex-col gap-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
        <p className="text-sm text-muted-foreground">{t('description')}</p>
      </header>

      <form
        method="get"
        action="/audit"
        className="grid gap-3 rounded-lg border p-4 sm:grid-cols-2 lg:grid-cols-4"
        aria-label={t('filters.legend')}
      >
        <label className="flex flex-col gap-1 text-sm lg:col-span-2">
          {t('filters.q')}
          <Input name="q" defaultValue={values.q} maxLength={100} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t('filters.action')}
          <Input name="action" defaultValue={values.action} maxLength={64} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t('filters.entityType')}
          <NativeSelect name="entityType" defaultValue={values.entityType ?? ''}>
            <NativeSelectOption value="">{t('filters.any')}</NativeSelectOption>
            {AUDIT_ENTITY_TYPES.map((type) => (
              <NativeSelectOption key={type} value={type}>
                {t(`entityTypes.${type}`)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </label>
        {(['entityId', 'actorUserId', 'customerId', 'siteId'] as const).map((field) => (
          <label key={field} className="flex flex-col gap-1 text-sm">
            {t(`filters.${field}`)}
            <Input name={field} defaultValue={values[field]} inputMode="numeric" />
          </label>
        ))}
        <label className="flex flex-col gap-1 text-sm">
          {t('filters.from')}
          <Input type="date" name="from" defaultValue={values.from} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t('filters.to')}
          <Input type="date" name="to" defaultValue={values.to} />
        </label>
        <div className="flex items-end gap-2 lg:col-span-2">
          <Button type="submit">{t('filters.apply')}</Button>
          <Button variant="outline" asChild>
            <a href="/audit">{t('filters.reset')}</a>
          </Button>
        </div>
      </form>

      {invalid && (
        <p role="alert" className="text-sm text-destructive">
          {t('invalidFilter')}
        </p>
      )}

      <AuditTable entries={page.items} />

      <nav className="flex gap-4 text-sm">
        {cursor && (
          <a href={hrefWith(values)} className="text-primary underline-offset-4 hover:underline">
            {t('newest')}
          </a>
        )}
        {page.nextCursor && (
          <a
            href={hrefWith(values, page.nextCursor)}
            className="text-primary underline-offset-4 hover:underline"
            rel="next"
          >
            {t('more')}
          </a>
        )}
      </nav>
    </section>
  );
}
