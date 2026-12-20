'use client';

import { useFormatter, useTranslations } from 'next-intl';
import { useServerAction } from '@/components/common/use-server-action';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { SessionDto } from '@/server/contracts/auth';
import { revokeSessionAction } from '../actions';

export function SessionsCard({ sessions }: { sessions: SessionDto[] }) {
  const t = useTranslations('account.security.sessions');
  const format = useFormatter();
  const revoke = useServerAction(revokeSessionAction, {
    successMessage: t('revoked'),
    refreshOnSuccess: true,
  });
  const when = (iso: string) =>
    format.dateTime(new Date(iso), { dateStyle: 'short', timeStyle: 'short' });

  return (
    <Card id="sessions">
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
      </CardHeader>
      <CardContent>
        {sessions.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('empty')}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('device')}</TableHead>
                <TableHead>{t('since')}</TableHead>
                <TableHead>{t('lastSeen')}</TableHead>
                <TableHead className="w-24" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {sessions.map((session) => (
                <TableRow key={session.id}>
                  <TableCell className="max-w-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="outline">{t(`method.${session.authMethod}`)}</Badge>
                      {session.current ? <Badge>{t('current')}</Badge> : null}
                    </div>
                    <div
                      className="truncate text-xs text-muted-foreground"
                      title={session.userAgent ?? ''}
                    >
                      {[session.ip, session.userAgent].filter(Boolean).join(' · ')}
                    </div>
                  </TableCell>
                  <TableCell>{when(session.createdAt)}</TableCell>
                  <TableCell>{when(session.lastSeenAt)}</TableCell>
                  <TableCell>
                    {session.current ? null : (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={revoke.pending}
                        onClick={() => void revoke.run({ id: session.id })}
                      >
                        {t('revoke')}
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
