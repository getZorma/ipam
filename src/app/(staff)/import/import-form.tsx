'use client';

import { useFormatter, useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { useProblemMessage } from '@/components/common/problem-message';
import { hasReauthHandler, requestReauth } from '@/lib/client/reauth';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { ImportType } from '@/server/contracts/enums';
import { CSV_DELIMITERS, type ImportJobDto } from '@/server/contracts/import-export';
import type { ErrorCode, ProblemDetails } from '@/server/contracts/problem';

const MAX_ROWS_SHOWN = 500;

async function call(url: string, init: RequestInit): Promise<ImportJobDto> {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, { ...init, credentials: 'same-origin' });
    if (response.ok) return (await response.json()) as ImportJobDto;
    const problem = (await response.json().catch(() => null)) as ProblemDetails | null;
    // Gateway-Import braucht eine frische Anmeldung: Step-up-Dialog, dann genau eine Wiederholung.
    if (problem?.code === 'reauth_required' && attempt === 0 && hasReauthHandler()) {
      const maxAge = Number(problem.details?.maxAgeMinutes);
      if (await requestReauth(Number.isFinite(maxAge) ? { maxAgeMinutes: maxAge } : {})) continue;
    }
    throw problem ?? new Error(`HTTP ${response.status}`);
  }
}

/** Zweistufiger Import über die REST-Endpunkte: Probelauf → Bericht → Übernehmen. */
export function ImportForm({ types }: { types: readonly ImportType[] }) {
  const t = useTranslations('importExport.import');
  const te = useTranslations('errors');
  const problemText = useProblemMessage();
  const format = useFormatter();
  const [type, setType] = useState<ImportType>(types[0] ?? 'addresses');
  const [job, setJob] = useState<ImportJobDto | null>(null);
  const [busy, setBusy] = useState<'validate' | 'commit' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [onlyProblems, setOnlyProblems] = useState(true);
  const [skipInvalid, setSkipInvalid] = useState(false);

  const fail = (cause: unknown) => {
    const problem = cause as Partial<ProblemDetails> | null;
    setError(
      problem?.code
        ? problem.code === 'reauth_required'
          ? t('reauth')
          : problemText(problem as ProblemDetails)
        : te('internal'),
    );
  };

  async function validate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const file = form.get('file');
    setError(null);
    if (!(file instanceof File) || file.size === 0) {
      setError(t('chooseFile'));
      return;
    }
    setBusy('validate');
    try {
      setJob(await call(`/api/v1/import/${type}`, { method: 'POST', body: form }));
      setSkipInvalid(false);
    } catch (cause) {
      fail(cause);
    } finally {
      setBusy(null);
    }
  }

  async function commit() {
    if (!job) return;
    setBusy('commit');
    setError(null);
    try {
      setJob(
        await call(`/api/v1/import/${job.id}/commit`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ skipInvalid }),
        }),
      );
    } catch (cause) {
      fail(cause);
    } finally {
      setBusy(null);
    }
  }

  const rows = job
    ? job.report.filter((r) => !onlyProblems || r.result !== 'ok').slice(0, MAX_ROWS_SHOWN)
    : [];
  const hasProblems = job ? job.stats.errors + job.stats.conflicts > 0 : false;
  const committable =
    job?.status === 'validated' && job.stats.ok > 0 && (!hasProblems || skipInvalid);

  return (
    <div className="flex flex-col gap-6">
      <form className="flex flex-col gap-4" onSubmit={validate}>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="import-type">{t('type')}</Label>
          <NativeSelect
            id="import-type"
            value={type}
            onChange={(event) => {
              setType(event.target.value as ImportType);
              setJob(null);
            }}
          >
            {types.map((value) => (
              <NativeSelectOption key={value} value={value}>
                {t(`types.${value}`)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <p className="text-xs text-muted-foreground">
            {type === 'addresses' ? t('columnsAddresses') : t('columnsPrefixes')}
          </p>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="import-delimiter">{t('delimiter')}</Label>
          <NativeSelect id="import-delimiter" name="delimiter" defaultValue=";">
            {CSV_DELIMITERS.map((value) => (
              <NativeSelectOption key={value} value={value}>
                {value}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="import-file">{t('file')}</Label>
          <Input id="import-file" name="file" type="file" accept=".csv,text/csv" required />
        </div>
        {type === 'addresses' ? (
          <>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="import-network">{t('networkId')}</Label>
              <Input id="import-network" name="networkId" inputMode="numeric" pattern="[0-9]*" />
              <p className="text-xs text-muted-foreground">{t('networkIdHint')}</p>
            </div>
            <div className="flex items-center gap-2">
              <Checkbox id="import-update" name="updateExisting" value="true" />
              <Label htmlFor="import-update">{t('updateExisting')}</Label>
            </div>
          </>
        ) : (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="import-reason">{t('reason')}</Label>
            <Input id="import-reason" name="reason" maxLength={500} />
            <p className="text-xs text-muted-foreground">{t('reasonHint')}</p>
          </div>
        )}
        <div>
          <Button type="submit" disabled={busy !== null}>
            {busy === 'validate' ? t('validating') : t('validate')}
          </Button>
        </div>
      </form>

      {error ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {job ? (
        <section className="flex flex-col gap-3" aria-labelledby="import-report">
          <h2 id="import-report" className="text-lg font-semibold">
            {t('reportTitle')}
          </h2>
          <p className="text-sm">
            <Badge variant="secondary">{t(`status.${job.status}`)}</Badge>{' '}
            {t('summary', {
              total: job.stats.total,
              ok: job.stats.ok,
              errors: job.stats.errors,
              conflicts: job.stats.conflicts,
            })}
            {job.status === 'validated'
              ? ` · ${t('expiresAt', {
                  date: format.dateTime(new Date(job.expiresAt), {
                    dateStyle: 'short',
                    timeStyle: 'short',
                  }),
                })}`
              : null}
          </p>
          <div className="flex items-center gap-2">
            <Checkbox
              id="import-only-problems"
              checked={onlyProblems}
              onCheckedChange={(value) => setOnlyProblems(value === true)}
            />
            <Label htmlFor="import-only-problems">{t('onlyProblems')}</Label>
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('line')}</TableHead>
                <TableHead>{t('label')}</TableHead>
                <TableHead>{t('result')}</TableHead>
                <TableHead>{t('message')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.line}>
                  <TableCell>{row.line}</TableCell>
                  <TableCell className="font-mono">{row.label}</TableCell>
                  <TableCell>
                    <Badge variant={row.result === 'ok' ? 'secondary' : 'destructive'}>
                      {row.code === 'applied' ? t('applied') : t(`results.${row.result}`)}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    {row.code && row.code !== 'applied' && te.has(row.code as ErrorCode)
                      ? te(row.code as ErrorCode)
                      : row.message}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {job.status === 'validated' ? (
            <div className="flex flex-col gap-3">
              {hasProblems ? (
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="import-skip"
                    checked={skipInvalid}
                    onCheckedChange={(value) => setSkipInvalid(value === true)}
                  />
                  <Label htmlFor="import-skip">{t('skipInvalid')}</Label>
                </div>
              ) : null}
              <div>
                <Button onClick={commit} disabled={!committable || busy !== null}>
                  {busy === 'commit' ? t('committing') : t('commit')}
                </Button>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
