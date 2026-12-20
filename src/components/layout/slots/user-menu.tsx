import { getTranslations } from 'next-intl/server';
import { getAuthContext } from '@/server/auth/context';
import { UserMenuDropdown } from './user-menu-dropdown';

/**
 * Layout-Slot (AP-00). Besitzer: AP-B1.
 * Benutzermenü: Name, Konto und Sicherheit, Sprache, Abmelden.
 * Die Layouts binden diesen Slot fest ein; das zuständige Paket ersetzt nur den Inhalt dieser
 * Datei (Export-Name und Props bleiben), damit Layout und Fachpaket nicht dieselbe Datei ändern.
 */
export async function UserMenuSlot() {
  const context = await getAuthContext();
  if (!context) return null;
  const t = await getTranslations('auth.userMenu');
  return (
    <UserMenuDropdown
      displayName={context.displayName}
      devActor={Boolean(context.devGrants)}
      labels={{
        open: t('open'),
        signedInAs: t('signedInAs'),
        account: t('account'),
        language: t('language'),
        german: t('german'),
        english: t('english'),
        logout: t('logout'),
        devActor: t('devActor'),
      }}
    />
  );
}
