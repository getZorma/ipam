import type { ReactNode } from 'react';
import type { ProblemDetails } from '@/server/contracts/problem';
import { PageHeader } from './page-header';
import { ErrorState } from './states';

/** RFC-7807-Objekt für „nicht erlaubt“ – Text kommt über den Fehlercode aus `errors.json`. */
export const FORBIDDEN_PROBLEM: ProblemDetails = {
  type: 'urn:zorma-ipam:problem:forbidden',
  title: 'Nicht erlaubt',
  status: 403,
  code: 'forbidden',
};

/**
 * Seite, die der Akteur nicht aufrufen darf (z. B. direkt per URL, obwohl die Navigation sie
 * ausblendet). Seiten rendern diese Komponente, statt einen `ForbiddenError` in die
 * Fehlergrenze laufen zu lassen – die Rechteprüfung selbst bleibt im Service.
 */
export function ForbiddenPage({ title }: { title: ReactNode }) {
  return (
    <section className="flex flex-col gap-4" data-testid="forbidden-page">
      <PageHeader title={title} />
      <ErrorState error={FORBIDDEN_PROBLEM} />
    </section>
  );
}
