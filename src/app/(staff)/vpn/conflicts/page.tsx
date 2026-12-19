import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { ConflictTable } from '@/components/ipam/vpn/conflict-table';
import { requireStaffPage } from '@/server/authz/actor';
import { can } from '@/server/authz/can';
import { vpnService } from '@/server/services';

export const metadata = { title: 'VPN – Überschneidungen' };

export default async function VpnConflictsPage() {
  const actor = await requireStaffPage();
  if (!can(actor, 'vpn.read')) notFound();
  const t = await getTranslations('vpn');
  const conflicts = await vpnService.listConflicts(actor);
  // Offene zuerst, akzeptierte (NAT) danach.
  const sorted = [
    ...conflicts.filter((c) => !c.overridden),
    ...conflicts.filter((c) => c.overridden),
  ];
  return (
    <section className="flex flex-col gap-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">{t('conflicts')}</h1>
        <p className="max-w-2xl text-sm text-muted-foreground">{t('overlap.description')}</p>
      </header>
      <ConflictTable conflicts={sorted} />
    </section>
  );
}
