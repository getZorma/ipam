import type { FieldPath, FieldValues, UseFormReturn } from 'react-hook-form';
import type { FieldIssue, ProblemDetails } from '@/server/contracts/problem';

/**
 * Überträgt `ProblemDetails.errors` (Pfad wie `gateways.0.address`) auf die Felder eines
 * react-hook-form-Formulars. Pfade entsprechen denen des Eingabeschemas.
 *
 * Die Meldung eines Feldes bleibt der rohe Server-Text; angezeigt wird sie über `fieldMessage()`
 * (`type` = Fehlercode des Problems), also in der Sprache der Oberfläche.
 *
 * @returns Text für den formularweiten Fehler: Meldungen ohne Feldpfad bzw. der übersetzte Fehler
 *   selbst, wenn es kein Validierungsfehler ist. `null`, wenn alles Feldern zugeordnet wurde.
 */
export function applyProblemToForm<TValues extends FieldValues>(
  form: Pick<UseFormReturn<TValues>, 'setError'>,
  problem: ProblemDetails,
  translate: {
    problemText: (problem: ProblemDetails) => string;
    fieldText: (issue: Pick<FieldIssue, 'code' | 'message'>) => string;
  },
): string | null {
  if (problem.code !== 'validation_failed' || !problem.errors?.length) {
    return translate.problemText(problem);
  }
  const rootMessages: string[] = [];
  let focused = false;
  for (const issue of problem.errors) {
    if (!issue.path) {
      rootMessages.push(translate.fieldText(issue));
      continue;
    }
    form.setError(
      issue.path as FieldPath<TValues>,
      { type: issue.code, message: issue.message },
      { shouldFocus: !focused },
    );
    focused = true;
  }
  return rootMessages.length > 0 ? rootMessages.join(' ') : null;
}
