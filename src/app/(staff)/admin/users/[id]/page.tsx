import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/common/page-header';
import { RoleBadges } from '@/components/ipam/user/role-badges';
import { UserActions } from '@/components/ipam/user/user-actions';
import { UserRolesCard } from '@/components/ipam/user/user-roles-card';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { requireStaffPage } from '@/server/authz/actor';
import { ForbiddenError, NotFoundError } from '@/server/errors';
import { customerService } from '@/server/services/customer';
import { siteService } from '@/server/services/site';
import { userService } from '@/server/services/user';
import {
  deleteUserAction,
  resendInviteAction,
  resetTotpAction,
  setUserRolesAction,
  updateUserAction,
} from '../actions';

export default async function UserPage({ params }: PageProps<'/admin/users/[id]'>) {
  const actor = await requireStaffPage();
  const t = await getTranslations('users');
  const tCommon = await getTranslations('common');
  const format = await getFormatter();
  const id = Number((await params).id);
  if (!Number.isSafeInteger(id) || id <= 0) notFound();

  let user;
  try {
    user = await userService.get(actor, id);
  } catch (error) {
    if (error instanceof NotFoundError || error instanceof ForbiddenError) notFound();
    throw error;
  }
  const [customers, sites] = await Promise.all([
    customerService.listAll(actor),
    siteService.listAll(actor).catch(() => []),
  ]);
  const date = (iso: string) => format.dateTime(new Date(iso), { dateStyle: 'medium' });
  const entra = user.identities[0];

  return (
    <section className="flex flex-col gap-4">
      <PageHeader
        breadcrumbLabel={tCommon('layout.breadcrumb')}
        breadcrumbs={[{ label: t('title'), href: '/admin/users' }, { label: user.displayName }]}
        title={user.displayName}
        description={user.email}
        meta={
          <>
            <Badge variant="outline">{t(`types.${user.type}`)}</Badge>
            <Badge variant={user.status === 'active' ? 'outline' : 'secondary'}>
              {t(`status.${user.status}`)}
            </Badge>
            {user.customer ? (
              <Link
                href={`/customers/${user.customer.id}`}
                className="text-sm underline underline-offset-4"
              >
                {user.customer.label}
              </Link>
            ) : null}
          </>
        }
        actions={
          <UserActions
            user={user}
            actions={{
              update: updateUserAction,
              remove: deleteUserAction,
              resendInvite: resendInviteAction,
              resetTotp: resetTotpAction,
            }}
          />
        }
      />

      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <Card>
          <CardHeader>
            <CardTitle>{t('detail.roles')}</CardTitle>
          </CardHeader>
          <CardContent>
            <UserRolesCard
              user={user}
              action={setUserRolesAction}
              sites={sites}
              customers={customers}
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t('detail.security')}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 text-sm">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
              <dt className="text-muted-foreground">{t('detail.password')}</dt>
              <dd>{user.hasPassword ? t('detail.passwordSet') : t('detail.passwordNone')}</dd>
              <dt className="text-muted-foreground">{t('detail.totp')}</dt>
              <dd>{user.hasTotp ? t('detail.totpOn') : t('detail.totpOff')}</dd>
              <dt className="text-muted-foreground">{t('detail.entra')}</dt>
              <dd>
                {entra
                  ? t('detail.entraLinked', { date: date(entra.linkedAt) })
                  : user.entraLinkPending
                    ? t('fields.entraLinkPending')
                    : t('detail.entraNone')}
              </dd>
              <dt className="text-muted-foreground">{t('columns.lastLogin')}</dt>
              <dd>
                {user.lastLoginAt
                  ? format.dateTime(new Date(user.lastLoginAt), {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    })
                  : t('never')}
              </dd>
              {user.username ? (
                <>
                  <dt className="text-muted-foreground">{t('fields.username')}</dt>
                  <dd className="ip-text">{user.username}</dd>
                </>
              ) : null}
            </dl>
            <div>
              <RoleBadges roles={user.roles} />
            </div>
            <p className="text-xs text-muted-foreground">
              {t('detail.created', { date: date(user.createdAt) })}
            </p>
          </CardContent>
        </Card>
      </div>
    </section>
  );
}
