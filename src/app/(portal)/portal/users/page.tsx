import { Plus } from 'lucide-react';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/common/page-header';
import { PortalCreateUserDialog, PortalUsersTable } from '@/components/ipam/user/portal-users';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { requirePortalPage } from '@/server/authz/actor';
import { can } from '@/server/authz/can';
import { ForbiddenError } from '@/server/errors';
import { customerService } from '@/server/services/customer';
import { userService } from '@/server/services/user';
import {
  createPortalUserAction,
  setPortalUserRoleAction,
  setPortalUserStatusAction,
} from './actions';

export async function generateMetadata() {
  const t = await getTranslations('users.portal');
  return { title: t('title') };
}

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

/**
 * Benutzerverwaltung im Portal – nur für Kunde-Admins. Der Kunde kommt aus den Rollen des
 * Akteurs (Reseller wählen unter ihren Kunden); eine fremde Kunden-ID in der URL wird ignoriert.
 */
export default async function PortalUsersPage({ searchParams }: PageProps<'/portal/users'>) {
  const actor = await requirePortalPage();
  const t = await getTranslations('users');
  const tCommon = await getTranslations('common');
  const params = await searchParams;

  const manageable = [
    ...new Set(
      actor.grants.flatMap((g) =>
        g.scope.type === 'customer' &&
        can(actor, 'customer_user.manage', { customerId: g.scope.customerId })
          ? [g.scope.customerId]
          : [],
      ),
    ),
  ];
  if (manageable.length === 0) notFound();
  const requested = Number(first(params.customer));
  const customerId = manageable.includes(requested)
    ? requested
    : manageable.includes(actor.customerId)
      ? actor.customerId
      : manageable[0]!;

  let page;
  try {
    page = await userService.listCustomerUsers(actor, customerId, { limit: 100 });
  } catch (error) {
    if (error instanceof ForbiddenError) notFound();
    throw error;
  }
  const customers = manageable.length > 1 ? await customerService.listAll(actor) : [];

  return (
    <section className="flex flex-col gap-4">
      <PageHeader
        title={t('portal.title')}
        description={t('portal.description')}
        breadcrumbLabel={tCommon('layout.breadcrumb')}
        actions={
          <PortalCreateUserDialog
            customerId={customerId}
            action={createPortalUserAction}
            trigger={
              <Button>
                <Plus aria-hidden />
                {t('portal.create')}
              </Button>
            }
          />
        }
      />
      {customers.length > 1 ? (
        <form action="/portal/users" method="get" className="flex items-center gap-2">
          <label htmlFor="customer" className="text-sm">
            {t('portal.selectCustomer')}
          </label>
          <NativeSelect id="customer" name="customer" defaultValue={String(customerId)}>
            {customers
              .filter((c) => manageable.includes(c.id))
              .map((c) => (
                <NativeSelectOption key={c.id} value={String(c.id)}>
                  {c.name}
                </NativeSelectOption>
              ))}
          </NativeSelect>
          <Button type="submit" variant="outline" size="sm">
            {tCommon('actions.apply')}
          </Button>
        </form>
      ) : null}
      <PortalUsersTable
        users={page.items}
        customerId={customerId}
        currentUserId={actor.userId}
        actions={{
          create: createPortalUserAction,
          setRole: setPortalUserRoleAction,
          setStatus: setPortalUserStatusAction,
        }}
      />
    </section>
  );
}
