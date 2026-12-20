import { describe, expect, it, vi } from 'vitest';
import type { ProblemDetails } from '@/server/contracts/problem';
import { applyProblemToForm } from './apply-problem';

const translate = {
  problemText: (p: ProblemDetails) => `E:${p.code}`,
  fieldText: (i: { code: string; message: string }) => `F:${i.code}`,
};

const problem = (over: Partial<ProblemDetails>): ProblemDetails => ({
  type: 'urn:zorma-ipam:problem:validation_failed',
  title: 'x',
  status: 400,
  code: 'validation_failed',
  ...over,
});

describe('applyProblemToForm', () => {
  it('bildet Feldpfade (auch verschachtelt) auf Formularfelder ab', () => {
    const setError = vi.fn();
    const root = applyProblemToForm(
      { setError },
      problem({
        errors: [
          { path: 'cidr', code: 'invalid_cidr', message: 'invalid_cidr' },
          { path: 'gateways.0.address', code: 'invalid_ip_address', message: 'invalid_ip_address' },
        ],
      }),
      translate,
    );
    expect(root).toBeNull();
    expect(setError).toHaveBeenCalledTimes(2);
    expect(setError).toHaveBeenNthCalledWith(
      1,
      'cidr',
      { type: 'invalid_cidr', message: 'invalid_cidr' },
      { shouldFocus: true },
    );
    expect(setError).toHaveBeenNthCalledWith(
      2,
      'gateways.0.address',
      { type: 'invalid_ip_address', message: 'invalid_ip_address' },
      { shouldFocus: false },
    );
  });

  it('gibt Meldungen ohne Feldpfad als Formularfehler zurück', () => {
    const setError = vi.fn();
    const root = applyProblemToForm(
      { setError },
      problem({ errors: [{ path: '', code: 'invalid_json', message: 'invalid_json' }] }),
      translate,
    );
    expect(setError).not.toHaveBeenCalled();
    expect(root).toBe('F:invalid_json');
  });

  it('übersetzt fachliche Fehler über den Fehlercode', () => {
    const setError = vi.fn();
    const root = applyProblemToForm(
      { setError },
      problem({ code: 'prefix_overlap', status: 409 }),
      translate,
    );
    expect(root).toBe('E:prefix_overlap');
    expect(setError).not.toHaveBeenCalled();
  });
});
