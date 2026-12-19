'use client';

import type { BackupMeta, JobSummary } from '@zorma-ipam/updater-contract/schemas';
import { useFormatter, useTranslations } from 'next-intl';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { useServerAction } from '@/components/common/use-server-action';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { AvailableReleaseDto, UpdateOverviewDto } from '@/server/contracts/system';
import { checkNowAction, rollbackAction, startBackupAction, startUpdateAction } from './actions';
import { Changelog } from './changelog';
import { JobProgress } from './job-progress';

const formatBytes = (bytes: number) =>
  bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(1)} GB`
    : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;

export interface UpdatesViewProps {
  overview: UpdateOverviewDto;
  jobs: JobSummary[];
  backups: BackupMeta[];
  /** Läuft bereits ein Job, zeigt die Seite sofort dessen Fortschritt. */
  runningJobId: string | null;
}

export function UpdatesView({ overview, jobs, backups, runningJobId }: UpdatesViewProps) {
  const t = useTranslations('system.updates');
  const format = useFormatter();
  const [activeJob, setActiveJob] = useState<string | null>(runningJobId);
  const [target, setTarget] = useState<AvailableReleaseDto | null>(null);
  const [rollbackOpen, setRollbackOpen] = useState(false);

  const start = useServerAction(startUpdateAction, {
    successMessage: t('started'),
    onSuccess: ({ jobId }) => setActiveJob(jobId),
  });
  const rollback = useServerAction(rollbackAction, {
    successMessage: t('rollback.started'),
    onSuccess: ({ jobId }) => setActiveJob(jobId),
  });
  const backup = useServerAction(startBackupAction, {
    successMessage: t('backups.created'),
    onSuccess: ({ jobId }) => setActiveJob(jobId),
  });
  const check = useServerAction(checkNowAction, {
    successMessage: false,
    refreshOnSuccess: true,
  });

  const date = (iso: string) =>
    format.dateTime(new Date(iso), { dateStyle: 'medium', timeStyle: 'short' });
  const blocked = !overview.updaterReachable || overview.busy || activeJob !== null;
  const previous = overview.rollback.previousVersion;

  return (
    <div className="flex flex-col gap-8">
      {!overview.updaterReachable ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{t('updaterUnreachable')}</AlertDescription>
        </Alert>
      ) : overview.busy && !activeJob ? (
        <Alert role="status">
          <AlertDescription>{t('busy')}</AlertDescription>
        </Alert>
      ) : null}

      <dl className="grid max-w-xl grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
        <dt className="text-muted-foreground">{t('installed')}</dt>
        <dd className="font-mono">{overview.installedVersion ?? t('unknownVersion')}</dd>
        <dt className="text-muted-foreground">{t('channel')}</dt>
        <dd>{overview.channel}</dd>
        <dt className="text-muted-foreground">{t('lastCheck')}</dt>
        <dd className="flex items-center gap-2">
          {overview.lastCheckAt ? date(overview.lastCheckAt) : t('neverChecked')}
          {overview.checkEnabled ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => check.run({})}
              disabled={check.pending}
            >
              {t('checkNow')}
            </Button>
          ) : null}
        </dd>
      </dl>
      {!overview.checkEnabled ? (
        <p className="text-sm text-muted-foreground">{t('checkDisabled')}</p>
      ) : null}
      {overview.lastCheckError ? (
        <p role="alert" className="text-sm text-destructive">
          {t('checkError', { error: overview.lastCheckError })}
        </p>
      ) : null}

      {activeJob ? <JobProgress key={activeJob} jobId={activeJob} /> : null}

      <section aria-labelledby="available-title" className="flex flex-col gap-3">
        <h2 id="available-title" className="text-lg font-semibold">
          {t('available')}
        </h2>
        {overview.available.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('noneAvailable')}</p>
        ) : (
          overview.available.map((release) => (
            <article
              key={release.version}
              className="flex flex-col gap-3 rounded-lg border p-4"
              data-testid={`release-${release.version}`}
            >
              <header className="flex flex-wrap items-center gap-2">
                <h3 className="font-mono text-base font-semibold">{release.version}</h3>
                {release.securityFix ? (
                  <Badge variant="destructive">{t('badges.security')}</Badge>
                ) : null}
                {release.contract ? <Badge variant="outline">{t('badges.contract')}</Badge> : null}
                {!release.installable ? (
                  <Badge variant="outline">{t('badges.intermediate')}</Badge>
                ) : null}
                <span className="text-xs text-muted-foreground">
                  {t('published', { date: date(release.publishedAt) })}
                </span>
              </header>
              {release.contract ? <p className="text-sm">{t('contractHint')}</p> : null}
              {!release.installable && release.path ? (
                <p className="text-sm">
                  {t('intermediatePath', { path: release.path.join(' → ') })}
                </p>
              ) : null}
              <details>
                <summary className="cursor-pointer text-sm">{t('changelog')}</summary>
                <div className="mt-2">
                  {release.changelog ? (
                    <Changelog markdown={release.changelog} />
                  ) : (
                    <p className="text-sm text-muted-foreground">{t('changelogUnavailable')}</p>
                  )}
                </div>
              </details>
              <div>
                <Button
                  disabled={blocked || !release.installable}
                  onClick={() => setTarget(release)}
                >
                  {t('start', { version: release.version })}
                </Button>
              </div>
            </article>
          ))
        )}
      </section>

      {overview.rollback.available && previous ? (
        <section aria-labelledby="rollback-title" className="flex flex-col gap-2">
          <h2 id="rollback-title" className="text-lg font-semibold">
            {t('rollback.title')}
          </h2>
          <p className="text-sm">{t('rollback.description', { version: previous })}</p>
          <p className="text-sm text-muted-foreground">
            {overview.rollback.method === 'restore'
              ? t('rollback.methodRestore')
              : t('rollback.methodImages')}
          </p>
          <div>
            <Button variant="outline" disabled={blocked} onClick={() => setRollbackOpen(true)}>
              {t('rollback.action')}
            </Button>
          </div>
        </section>
      ) : null}

      <section aria-labelledby="backups-title" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="backups-title" className="text-lg font-semibold">
            {t('backups.title')}
          </h2>
          <Button
            variant="outline"
            disabled={blocked || backup.pending}
            onClick={() => backup.run({})}
          >
            {t('backups.create')}
          </Button>
        </div>
        {overview.lastBackupAt ? (
          <p className="text-sm text-muted-foreground">
            {t('backups.lastBackup', { date: date(overview.lastBackupAt) })}
          </p>
        ) : null}
        {backups.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('backups.empty')}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('backups.colFile')}</TableHead>
                <TableHead>{t('backups.colKind')}</TableHead>
                <TableHead>{t('backups.colCreated')}</TableHead>
                <TableHead>{t('backups.colVersion')}</TableHead>
                <TableHead>{t('backups.colSize')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {backups.map((entry) => (
                <TableRow key={entry.file}>
                  <TableCell className="font-mono text-xs">
                    {entry.file}
                    {entry.encrypted ? (
                      <Badge variant="outline" className="ml-2">
                        {t('backups.encrypted')}
                      </Badge>
                    ) : null}
                  </TableCell>
                  <TableCell>{t(`backups.kind.${entry.kind}`)}</TableCell>
                  <TableCell>{date(entry.createdAt)}</TableCell>
                  <TableCell className="font-mono">{entry.appVersion}</TableCell>
                  <TableCell>{formatBytes(entry.sizeBytes)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <p className="text-xs text-muted-foreground">{t('backups.restoreHint')}</p>
      </section>

      <section aria-labelledby="history-title" className="flex flex-col gap-3">
        <h2 id="history-title" className="text-lg font-semibold">
          {t('history')}
        </h2>
        {jobs.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('noJobs')}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('colJob')}</TableHead>
                <TableHead>{t('colStatus')}</TableHead>
                <TableHead>{t('colVersion')}</TableHead>
                <TableHead>{t('colStarted')}</TableHead>
                <TableHead>{t('colBy')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {jobs.map((job) => (
                <TableRow key={job.id}>
                  <TableCell>{t(`jobKind.${job.kind}`)}</TableCell>
                  <TableCell>
                    <Badge variant={job.status === 'failed' ? 'destructive' : 'secondary'}>
                      {t(`jobStatus.${job.status}`)}
                    </Badge>
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {job.fromVersion && job.toVersion
                      ? `${job.fromVersion} → ${job.toVersion}`
                      : (job.toVersion ?? job.fromVersion ?? '')}
                  </TableCell>
                  <TableCell>{date(job.startedAt)}</TableCell>
                  <TableCell>{job.requestedBy.label}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>

      <ConfirmDialog
        open={target !== null}
        onOpenChange={(open) => !open && setTarget(null)}
        title={target ? t('confirmTitle', { version: target.version }) : undefined}
        description={`${t('confirmDescription')} ${t('reauthNote')}`}
        confirmLabel={t('confirmAction')}
        requireText={target?.version}
        onConfirm={async () => {
          if (!target) return;
          const result = await start.run({
            version: target.version,
            confirmVersion: target.version,
          });
          if (!result.ok) throw new Error(result.error.code);
        }}
      />

      <ConfirmDialog
        open={rollbackOpen}
        onOpenChange={setRollbackOpen}
        title={previous ? t('rollback.confirmTitle', { version: previous }) : undefined}
        description={`${
          overview.rollback.method === 'restore'
            ? t('rollback.methodRestore')
            : t('rollback.methodImages')
        } ${t('reauthNote')}`}
        confirmLabel={t('rollback.action')}
        destructive
        requireText={previous ?? undefined}
        onConfirm={async () => {
          if (!previous) return;
          const result = await rollback.run({ confirmVersion: previous });
          if (!result.ok) throw new Error(result.error.code);
        }}
      />
    </div>
  );
}
