import { Lock, Pencil, Route } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import type {
  GatewayCustomerDto,
  GatewayStaffDto,
  NetworkCustomerDto,
  NetworkStaffDto,
} from '@/server/contracts/networks';

export interface NetworkSettingsCardProps {
  network: NetworkStaffDto | NetworkCustomerDto;
  /**
   * Ziel von „Netz bearbeiten“. Der Knopf erscheint nur mit `capabilities.canEditNetwork`
   * UND gesetztem `editHref` – das Portal übergibt keinen Link.
   */
  editHref?: string;
}

const isStaffNetwork = (
  network: NetworkStaffDto | NetworkCustomerDto,
): network is NetworkStaffDto => 'settingsVersion' in network;
const isStaffGateway = (
  gateway: GatewayStaffDto | GatewayCustomerDto,
): gateway is GatewayStaffDto => 'device' in gateway;

/**
 * Kopfkarte „Netzeinstellungen“ – **nur lesbar**: CIDR, Maske, VLAN, Standort, DNS,
 * DHCP-Bereiche und Gateways mit Rollen-Badge und Schloss. Reine Komponente ohne Zustand;
 * gleiche Darstellung für Betreiber und Kundenportal.
 */
export function NetworkSettingsCard({ network, editHref }: NetworkSettingsCardProps) {
  const t = useTranslations('networks');
  const staff = isStaffNetwork(network);
  const { prefix } = network;
  const showEdit = network.capabilities.canEditNetwork && !!editHref;

  const row = (label: string, value: React.ReactNode) => (
    <div className="grid gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm">{value ?? <span className="text-muted-foreground">–</span>}</dd>
    </div>
  );

  return (
    <Card data-testid="network-settings-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {t('settings.title')}
          <Lock
            className="size-4 text-muted-foreground"
            aria-label={t('settings.readOnly')}
            role="img"
          />
        </CardTitle>
        <CardDescription>
          {t('settings.description')}
          {!staff && network.shared ? ` ${t('settings.sharedHint')}` : ''}
        </CardDescription>
        {showEdit ? (
          <CardAction>
            <Button asChild size="sm" variant="outline">
              <Link href={editHref}>
                <Pencil aria-hidden /> {t('settings.edit')}
              </Link>
            </Button>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent className="grid gap-6">
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {row(t('settings.cidr'), <span className="font-mono">{prefix.cidr}</span>)}
          {row(t('settings.netmask'), <span className="font-mono">{network.netmask}</span>)}
          {row(
            t('settings.usable'),
            <span className="font-mono">
              {network.usableFirst} – {network.usableLast}
            </span>,
          )}
          {row(t('settings.status'), t(`status.${prefix.status}`))}
          {row(
            t('settings.site'),
            prefix.site ? `${prefix.site.name} (${prefix.site.code})` : null,
          )}
          {row(
            t('settings.vlan'),
            network.vlan ? `${network.vlan.vid} – ${network.vlan.name}` : null,
          )}
          {row(t('settings.dnsDomain'), network.dnsDomain)}
          {row(
            t('settings.dnsServers'),
            network.dnsServers.length > 0 ? (
              <span className="font-mono">{network.dnsServers.join(', ')}</span>
            ) : null,
          )}
          {row(
            t('settings.dhcpMode'),
            <>
              {t(`dhcpMode.${network.dhcpMode}`)}
              {staff && network.dhcpNote ? ` – ${network.dhcpNote}` : ''}
            </>,
          )}
          {'customer' in prefix && prefix.customer
            ? row(t('settings.customer'), prefix.customer.label)
            : null}
        </dl>

        <section aria-labelledby="dhcp-ranges-title" className="grid gap-2">
          <h3 id="dhcp-ranges-title" className="text-sm font-medium">
            {t('settings.dhcpRanges')}
          </h3>
          {network.dhcpRanges.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('settings.noDhcpRanges')}</p>
          ) : (
            <ul className="grid gap-1 text-sm" data-testid="dhcp-ranges">
              {network.dhcpRanges.map((range) => (
                <li key={range.id} className="flex flex-wrap items-center gap-2">
                  <span className="font-mono">
                    {range.start} – {range.end}
                  </span>
                  <span className="text-muted-foreground">({range.size})</span>
                  {range.description ? <span>{range.description}</span> : null}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="gateways-title" className="grid gap-2">
          <h3 id="gateways-title" className="flex items-center gap-1.5 text-sm font-medium">
            {t('settings.gateways')}
          </h3>
          {network.gateways.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('settings.noGateways')}</p>
          ) : (
            <ul className="grid gap-2" data-testid="gateways">
              {network.gateways.map((gateway) => (
                <li
                  key={gateway.id}
                  className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-sm"
                >
                  <Lock className="size-3.5 text-violet-600 dark:text-violet-300" aria-hidden />
                  <span className="font-mono font-medium">{gateway.address}</span>
                  <Badge variant="outline">{t(`gatewayRole.${gateway.role}`)}</Badge>
                  {gateway.groupNo !== null ? (
                    <span className="text-muted-foreground">
                      {t('settings.group', { group: gateway.groupNo })}
                    </span>
                  ) : null}
                  {gateway.priority !== null ? (
                    <span className="text-muted-foreground">
                      {t('settings.priority', { priority: gateway.priority })}
                    </span>
                  ) : null}
                  {gateway.isDefaultRoute ? (
                    <Badge variant="secondary">
                      <Route className="size-3" aria-hidden /> {t('settings.defaultRoute')}
                    </Badge>
                  ) : null}
                  {isStaffGateway(gateway) && gateway.device ? (
                    <span className="text-muted-foreground">{gateway.device}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>
      </CardContent>
    </Card>
  );
}
