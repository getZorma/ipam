'use client';

import { Unlink } from 'lucide-react';
import Link from 'next/link';
import { useFormatter, useTranslations } from 'next-intl';
import {
  ReleaseAssignmentDialog,
  type AssignmentTarget,
} from '@/components/ipam/assignment/assign-customer-dialog';
import type { ActionFn } from '@/components/ipam/site/form-kit';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { AssignmentStaffDto } from '@/server/contracts/assignments';

/**
 * Zuweisungen eines Kunden – Netze oder Einzel-IPs. Laufende Zuweisungen lassen sich mit
 * `releaseAction` (und Recht `assignment.prefix`/`assignment.address`) beenden; beendete
 * Zeilen bleiben als Historie lesbar, auch wenn das Objekt inzwischen gelöscht ist.
 */
export function CustomerAssignmentsTable({
  assignments,
  type,
  releaseAction,
  customerName,
  emptyText,
}: {
  assignments: readonly AssignmentStaffDto[];
  type: 'prefix' | 'address';
  /** Nur übergeben, wenn der Akteur das Recht zum Entziehen hat. */
  releaseAction?: ActionFn;
  customerName: string;
  emptyText: string;
}) {
  const t = useTranslations('customers');
  const format = useFormatter();
  const date = (iso: string) => format.dateTime(new Date(iso), { dateStyle: 'medium' });

  if (assignments.length === 0) {
    return (
      <p className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
        {emptyText}
      </p>
    );
  }
  const target = (a: AssignmentStaffDto): AssignmentTarget | null => {
    const id = type === 'prefix' ? a.prefixId : a.addressId;
    return id ? { type, id, label: a.range } : null;
  };
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{type === 'prefix' ? t('networks.range') : t('addresses.range')}</TableHead>
          <TableHead>{t('networks.assignedAt')}</TableHead>
          <TableHead>{t('networks.releasedAt')}</TableHead>
          {releaseAction ? <TableHead className="w-0" /> : null}
        </TableRow>
      </TableHeader>
      <TableBody>
        {assignments.map((a) => {
          const row = target(a);
          return (
            <TableRow key={a.id}>
              <TableCell className="font-mono">
                {row && type === 'prefix' && !a.releasedAt ? (
                  <Link href={`/networks/${row.id}`} className="underline-offset-4 hover:underline">
                    {a.range}
                  </Link>
                ) : (
                  a.range
                )}
              </TableCell>
              <TableCell>{date(a.assignedAt)}</TableCell>
              <TableCell>{a.releasedAt ? date(a.releasedAt) : '–'}</TableCell>
              {releaseAction ? (
                <TableCell className="text-right">
                  {row && !a.releasedAt ? (
                    <ReleaseAssignmentDialog
                      target={row}
                      customerName={customerName}
                      action={releaseAction}
                      trigger={
                        <Button variant="outline" size="sm">
                          <Unlink aria-hidden />
                          {/* gleiche Beschriftung wie im Dialog */}
                          <ReleaseLabel />
                        </Button>
                      }
                    />
                  ) : null}
                </TableCell>
              ) : null}
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

function ReleaseLabel() {
  const t = useTranslations('assignments');
  return <>{t('actions.release')}</>;
}
