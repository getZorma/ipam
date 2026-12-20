'use client';

import { Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { ROLES, ROLE_DEFINITIONS, SCOPE_TYPES, isValidRoleScope } from '@/server/authz/roles';
import type { Role, ScopeType, UserType } from '@/server/contracts/enums';
import type { z } from 'zod';
import type { roleAssignmentInputSchema } from '@/server/contracts/users';

export interface SiteOption {
  id: number;
  code: string;
  name: string;
}
export interface CustomerOption {
  id: number;
  customerNo: string;
  name: string;
}

/**
 * Zeile im Editor (Eingabeform des Vertragsschemas: IDs sind dort `unknown`, weil sie aus
 * Strings gewandelt werden). Unvollständige Zeilen (Standort/Kunde fehlt) haben ID 0.
 */
export type RoleRow = z.input<typeof roleAssignmentInputSchema>;
type Row = RoleRow;

const scopeOf = (type: ScopeType, siteId = 0, customerId = 0): Row['scope'] =>
  type === 'site'
    ? { type, siteId }
    : type === 'customer'
      ? { type, customerId }
      : { type: 'global' };

/** Zulässige Rollen und Geltungsbereiche – ausschließlich nach `isValidRoleScope()`. */
export const rolesFor = (userType: UserType): Role[] =>
  ROLES.filter((role) => SCOPE_TYPES.some((scope) => isValidRoleScope(userType, role, scope)));

export const scopesFor = (userType: UserType, role: Role): ScopeType[] =>
  SCOPE_TYPES.filter((scope) => isValidRoleScope(userType, role, scope));

/** Neue Standardzeile: niedrigste Rolle mit dem ersten zulässigen Geltungsbereich. */
function defaultRow(userType: UserType, roles: readonly Role[]): Row {
  const role = userType === 'customer' ? 'customer_user' : (roles.at(-1) ?? 'readonly');
  return { role, scope: scopeOf(scopesFor(userType, role)[0] ?? 'global') };
}

/**
 * Bearbeitet eine Liste von Rollenzuweisungen (Rolle + Geltungsbereich). Das Formular
 * kennt keine Regeln: Welche Kombinationen angeboten werden, entscheidet `isValidRoleScope()`
 * (dieselbe Funktion prüft der Server). `allowedRoles` schränkt die Auswahl weiter ein.
 */
export function RolesEditor({
  userType,
  value,
  onChange,
  sites,
  customers,
  allowedRoles,
  disabled,
  idPrefix = 'roles',
}: {
  userType: UserType;
  value: readonly Row[];
  onChange: (next: Row[]) => void;
  sites: readonly SiteOption[];
  customers: readonly CustomerOption[];
  allowedRoles?: readonly Role[];
  disabled?: boolean;
  idPrefix?: string;
}) {
  const t = useTranslations('users');
  const roles = rolesFor(userType).filter((r) => !allowedRoles || allowedRoles.includes(r));

  const update = (index: number, row: Row) =>
    onChange(value.map((existing, i) => (i === index ? row : existing)));

  return (
    <div className="grid gap-2" data-testid="roles-editor">
      {value.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('rolesEditor.empty')}</p>
      ) : null}
      {value.map((row, index) => {
        const scopes = scopesFor(userType, row.role);
        const siteId = row.scope.type === 'site' ? Number(row.scope.siteId) || 0 : 0;
        const customerId = row.scope.type === 'customer' ? Number(row.scope.customerId) || 0 : 0;
        const id = `${idPrefix}-${index}`;
        return (
          <div
            key={index}
            className="grid gap-2 rounded-lg border p-2 sm:grid-cols-[1fr_1fr_1.4fr_auto] sm:items-end"
            data-testid="role-row"
          >
            <label className="grid gap-1 text-xs font-medium" htmlFor={`${id}-role`}>
              {t('rolesEditor.role')}
              <NativeSelect
                id={`${id}-role`}
                className="w-full"
                value={row.role}
                disabled={disabled}
                onChange={(event) => {
                  const role = event.target.value as Role;
                  const next = scopesFor(userType, role);
                  update(index, {
                    role,
                    scope: next.includes(row.scope.type)
                      ? scopeOf(row.scope.type, siteId, customerId)
                      : scopeOf(next[0] ?? 'global'),
                  });
                }}
              >
                {roles.map((role) => (
                  <NativeSelectOption key={role} value={role}>
                    {t(ROLE_DEFINITIONS[role].labelKey as 'roles.superadmin')}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </label>
            <label className="grid gap-1 text-xs font-medium" htmlFor={`${id}-scope`}>
              {t('rolesEditor.scope')}
              <NativeSelect
                id={`${id}-scope`}
                className="w-full"
                value={row.scope.type}
                disabled={disabled || scopes.length <= 1}
                onChange={(event) =>
                  update(index, { ...row, scope: scopeOf(event.target.value as ScopeType) })
                }
              >
                {scopes.map((scope) => (
                  <NativeSelectOption key={scope} value={scope}>
                    {t(`scopes.${scope}`)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </label>
            <div>
              {row.scope.type === 'site' ? (
                <label className="grid gap-1 text-xs font-medium" htmlFor={`${id}-site`}>
                  {t('rolesEditor.site')}
                  <NativeSelect
                    id={`${id}-site`}
                    className="w-full"
                    value={String(siteId)}
                    disabled={disabled}
                    aria-invalid={siteId === 0}
                    onChange={(event) =>
                      update(index, { ...row, scope: scopeOf('site', Number(event.target.value)) })
                    }
                  >
                    <NativeSelectOption value="0">{t('rolesEditor.pickSite')}</NativeSelectOption>
                    {sites.map((site) => (
                      <NativeSelectOption key={site.id} value={String(site.id)}>
                        {site.code} – {site.name}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </label>
              ) : null}
              {row.scope.type === 'customer' ? (
                <label className="grid gap-1 text-xs font-medium" htmlFor={`${id}-customer`}>
                  {t('rolesEditor.customer')}
                  <NativeSelect
                    id={`${id}-customer`}
                    className="w-full"
                    value={String(customerId)}
                    disabled={disabled}
                    aria-invalid={customerId === 0}
                    onChange={(event) =>
                      update(index, {
                        ...row,
                        scope: scopeOf('customer', 0, Number(event.target.value)),
                      })
                    }
                  >
                    <NativeSelectOption value="0">
                      {t('rolesEditor.pickCustomer')}
                    </NativeSelectOption>
                    {customers.map((customer) => (
                      <NativeSelectOption key={customer.id} value={String(customer.id)}>
                        {customer.customerNo} – {customer.name}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </label>
              ) : null}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              disabled={disabled}
              onClick={() => onChange(value.filter((_, i) => i !== index))}
            >
              <Trash2 aria-hidden />
              <span className="sr-only">{t('actions.removeRole')}</span>
            </Button>
          </div>
        );
      })}
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || roles.length === 0}
          onClick={() => onChange([...value, defaultRow(userType, roles)])}
        >
          <Plus aria-hidden />
          {t('actions.addRole')}
        </Button>
      </div>
    </div>
  );
}
