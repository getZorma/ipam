import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { getActor } from '@/server/authz/actor';
import { can } from '@/server/authz/can';
import { updateService } from '@/server/services/update';

/**
 * Layout-Slot (Besitzer: AP-B8): Hinweis für Superadmins, wenn laut letztem Update-Check eine
 * neuere Version verfügbar ist. Liest nur `system_state` (kein Netzwerkzugriff beim Rendern);
 * der Check selbst läuft im Scheduler bzw. beim Öffnen der Updates-Seite. Fehler führen nie
 * dazu, dass die Seite nicht lädt.
 */
export async function UpdateBannerSlot() {
  const actor = await getActor().catch(() => null);
  if (!actor || actor.type !== 'staff' || !can(actor, 'system.update')) return null;
  const version = await updateService.pendingVersion().catch(() => null);
  if (!version) return null;
  const t = await getTranslations('system.banner');
  return (
    <div
      role="status"
      data-testid="update-banner"
      className="flex flex-wrap items-center gap-2 border-b bg-primary/10 px-4 py-2 text-sm"
    >
      <span>{t('available', { version })}</span>
      <Link href="/admin/system/updates" className="font-medium underline underline-offset-4">
        {t('link')}
      </Link>
    </div>
  );
}
