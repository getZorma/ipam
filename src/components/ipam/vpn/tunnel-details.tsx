import { useTranslations } from 'next-intl';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { VpnEndpointDto, VpnTunnelDto } from '@/server/contracts/vpn';
import { ConflictCountBadge, TunnelStatusBadge } from './vpn-badges';

/** Lesende Ansicht eines Tunnels. */
export function TunnelDetails({ tunnel }: { tunnel: VpnTunnelDto }) {
  const t = useTranslations('vpn');
  const rows: Array<[string, React.ReactNode]> = [
    [t('columns.type'), t(`type.${tunnel.type}`)],
    [t('columns.status'), <TunnelStatusBadge key="s" status={tunnel.status} />],
    [
      t('columns.sites'),
      `${tunnel.siteA.code} – ${tunnel.siteA.name} ↔ ${tunnel.siteB.code} – ${tunnel.siteB.name}`,
    ],
    [t('columns.routing'), t(`routing.${tunnel.routing}`)],
    [t('columns.transit'), tunnel.transit ? '✓' : '–'],
    [t('tunnel.mtu'), tunnel.mtu ?? '–'],
    [
      t('columns.transfer'),
      tunnel.transferPrefix ? (
        <span key="tp" className="font-mono">
          {tunnel.transferPrefix.cidr}
          {tunnel.pool ? (
            <span className="font-sans text-muted-foreground"> · {tunnel.pool.name}</span>
          ) : null}
        </span>
      ) : (
        t('tunnel.noTransfer')
      ),
    ],
    [t('tunnel.secretLocation'), tunnel.secretLocation ?? '–'],
    [t('columns.conflicts'), <ConflictCountBadge key="c" count={tunnel.conflictCount} />],
  ];
  return (
    <div className="flex flex-col gap-6" data-testid="vpn-tunnel-details">
      <Card>
        <CardContent>
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
            {rows.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          {tunnel.notes ? <p className="mt-4 text-sm whitespace-pre-wrap">{tunnel.notes}</p> : null}
        </CardContent>
      </Card>
      <div className="grid gap-6 lg:grid-cols-2">
        <EndpointCard endpoint={tunnel.endpoints.a} />
        <EndpointCard endpoint={tunnel.endpoints.b} />
      </div>
      <Card>
        <CardHeader>
          <CardTitle>{t('routes.title')}</CardTitle>
        </CardHeader>
        <CardContent>
          {tunnel.routes.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('routes.empty')}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('routes.direction')}</TableHead>
                  <TableHead>{t('routes.kind')}</TableHead>
                  <TableHead>{t('routes.cidr')}</TableHead>
                  <TableHead>{t('routes.metric')}</TableHead>
                  <TableHead>NAT</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tunnel.routes.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell>{t(`direction.${r.direction}`)}</TableCell>
                    <TableCell>{t(`routeKind.${r.kind}`)}</TableCell>
                    <TableCell className="font-mono text-xs">{r.cidr}</TableCell>
                    <TableCell>{r.metric ?? '–'}</TableCell>
                    <TableCell>{r.nat ? '✓' : ''}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function EndpointCard({ endpoint }: { endpoint: VpnEndpointDto }) {
  const t = useTranslations('vpn.endpoint');
  const fields = [
    ['deviceName', endpoint.deviceName],
    ['publicEndpoint', endpoint.publicEndpoint],
    ['port', endpoint.port],
    ['tunnelIp', endpoint.tunnelIp],
    ['publicKey', endpoint.publicKey],
    ['ikeId', endpoint.ikeId],
    ['asn', endpoint.asn],
    ['keepalive', endpoint.keepalive],
    ['gatewayId', endpoint.gatewayId],
  ] as const;
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          {t('title', { side: endpoint.side.toUpperCase() })} · {endpoint.site.code}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]">
          {fields.map(([key, value]) => (
            <div key={key} className="contents">
              <dt className="text-muted-foreground">{t(key)}</dt>
              <dd
                className={
                  key === 'tunnelIp' || key === 'publicKey' ? 'font-mono break-all' : undefined
                }
              >
                {value ?? '–'}
              </dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  );
}
