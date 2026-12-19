import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IntlWrapper } from '@/lib/client/test-utils';
import { registerReauthHandler } from '@/lib/client/reauth';
import type { ActionResult, ProblemDetails } from '@/server/contracts/problem';
import { useServerAction } from './use-server-action';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

const wrapper = ({ children }: { children: ReactNode }) => <IntlWrapper>{children}</IntlWrapper>;

const problem = (
  code: ProblemDetails['code'],
  extra: Partial<ProblemDetails> = {},
): ProblemDetails => ({
  type: `urn:zorma-ipam:problem:${code}`,
  title: 'Titel',
  status: 409,
  code,
  ...extra,
});
const fail = (
  code: ProblemDetails['code'],
  extra?: Partial<ProblemDetails>,
): ActionResult<never> => ({
  ok: false,
  error: problem(code, extra),
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('useServerAction', () => {
  it('meldet Erfolg per Toast und ruft onSuccess', async () => {
    const onSuccess = vi.fn();
    const action = vi.fn().mockResolvedValue({ ok: true, data: { id: 1 } });
    const { result } = renderHook(
      () => useServerAction(action, { onSuccess, refreshOnSuccess: true }),
      {
        wrapper,
      },
    );
    await act(async () => {
      await result.current.run({ a: 1 });
    });
    expect(action).toHaveBeenCalledWith({ a: 1 });
    expect(toast.success).toHaveBeenCalledWith('Gespeichert');
    expect(onSuccess).toHaveBeenCalledWith({ id: 1 });
    expect(refresh).toHaveBeenCalled();
    expect(result.current.error).toBeNull();
  });

  it('zeigt Fehler mit dem Text aus errors.json und der Referenz', async () => {
    const action = vi.fn().mockResolvedValue(fail('prefix_overlap', { instance: 'req-42' }));
    const onError = vi.fn();
    const { result } = renderHook(() => useServerAction(action, { onError }), { wrapper });
    await act(async () => {
      await result.current.run({});
    });
    expect(toast.error).toHaveBeenCalledWith(
      'Der Prefix überschneidet sich mit einem bestehenden.',
      {
        description: 'Referenz: req-42',
      },
    );
    expect(result.current.error?.code).toBe('prefix_overlap');
    expect(onError).toHaveBeenCalledOnce();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('kann den Fehler-Toast unterdrücken', async () => {
    const action = vi.fn().mockResolvedValue(fail('forbidden'));
    const { result } = renderHook(() => useServerAction(action, { silentErrors: true }), {
      wrapper,
    });
    await act(async () => {
      await result.current.run({});
    });
    expect(toast.error).not.toHaveBeenCalled();
    expect(result.current.error?.code).toBe('forbidden');
  });

  it('weist im Mock-Modus auf „Mock“ hin', async () => {
    const action = vi.fn().mockResolvedValue({ ok: true, data: { mock: true } });
    const { result } = renderHook(() => useServerAction(action), { wrapper });
    await act(async () => {
      await result.current.run({});
    });
    expect(toast.info).toHaveBeenCalledWith(expect.stringContaining('Mock'));
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('fängt Netzwerkfehler ab', async () => {
    const action = vi.fn().mockRejectedValue(new Error('offline'));
    const { result } = renderHook(() => useServerAction(action), { wrapper });
    await act(async () => {
      await result.current.run({});
    });
    expect(result.current.error?.code).toBe('upstream_unavailable');
    expect(toast.error).toHaveBeenCalled();
  });

  it('reicht reauth_required an den Step-up-Dialog und wiederholt die Aktion einmal', async () => {
    const handler = vi.fn().mockResolvedValue(true);
    const unregister = registerReauthHandler(handler);
    const action = vi
      .fn()
      .mockResolvedValueOnce(
        fail('reauth_required', { status: 401, details: { maxAgeMinutes: 15 } }),
      )
      .mockResolvedValueOnce({ ok: true, data: 'fertig' });
    const { result } = renderHook(() => useServerAction(action), { wrapper });
    let outcome: ActionResult<unknown> | undefined;
    await act(async () => {
      outcome = await result.current.run({ x: 1 });
    });
    unregister();
    expect(handler).toHaveBeenCalledWith({ maxAgeMinutes: 15 });
    expect(action).toHaveBeenCalledTimes(2);
    expect(outcome).toEqual({ ok: true, data: 'fertig' });
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('wiederholt nicht, wenn der Step-up abgebrochen wurde', async () => {
    const unregister = registerReauthHandler(async () => false);
    const action = vi.fn().mockResolvedValue(fail('reauth_required', { status: 401 }));
    const { result } = renderHook(() => useServerAction(action), { wrapper });
    await act(async () => {
      await result.current.run({});
    });
    unregister();
    expect(action).toHaveBeenCalledTimes(1);
    expect(toast.info).toHaveBeenCalledWith('Die erneute Anmeldung wurde abgebrochen.');
    expect(result.current.error?.code).toBe('reauth_required');
  });

  it('zeigt reauth_required als normalen Fehler, wenn kein Dialog registriert ist', async () => {
    const action = vi.fn().mockResolvedValue(fail('reauth_required', { status: 401 }));
    const { result } = renderHook(() => useServerAction(action), { wrapper });
    await act(async () => {
      await result.current.run({});
    });
    expect(action).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Bitte bestätigen Sie Ihre Anmeldung erneut.', {
        description: undefined,
      }),
    );
  });

  it('zeigt „pending“ während der Ausführung', async () => {
    let resolve!: (value: ActionResult<number>) => void;
    const action = vi.fn().mockReturnValue(new Promise((r) => (resolve = r)));
    const { result } = renderHook(() => useServerAction(action), { wrapper });
    let promise!: Promise<unknown>;
    act(() => {
      promise = result.current.run({});
    });
    expect(result.current.pending).toBe(true);
    await act(async () => {
      resolve({ ok: true, data: 1 });
      await promise;
    });
    expect(result.current.pending).toBe(false);
  });
});
