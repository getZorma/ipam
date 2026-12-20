import { useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import type { RoleAssignmentDto } from '@/server/contracts/users';

/** Rollen als Badges: „Netzadmin · FRA1“, Entra-Rollen mit Hinweis. */
export function RoleBadges({ roles }: { roles: readonly RoleAssignmentDto[] }) {
  const t = useTranslations('users');
  if (roles.length === 0) return <span className="text-muted-foreground">{t('noRoles')}</span>;
  return (
    <ul className="flex flex-wrap gap-1" aria-label={t('columns.roles')}>
      {roles.map((role, index) => (
        <li key={index}>
          <Badge variant={role.source === 'manual' ? 'outline' : 'secondary'}>
            {t(`roles.${role.role}`)}
            {role.scopeLabel ? <span className="font-normal"> · {role.scopeLabel}</span> : null}
            {role.source !== 'manual' ? (
              <span className="font-normal opacity-70"> · {t('rolesEditor.entraBadge')}</span>
            ) : null}
          </Badge>
        </li>
      ))}
    </ul>
  );
}
