import { describe, expect, it, vi } from 'vitest';
import { IPAMCTL_EXIT } from '@zorma-ipam/updater-contract';
import { main } from './cli';

describe('ipamctl (Skelett)', () => {
  it('kennt die Befehle des Vertrags', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await main(['version'])).toBe(IPAMCTL_EXIT.OK);
    expect(await main([])).toBe(IPAMCTL_EXIT.USAGE);
    expect(await main(['format-disk'])).toBe(IPAMCTL_EXIT.USAGE);
    expect(await main(['update'])).toBe(IPAMCTL_EXIT.ERROR);
    log.mockRestore();
    error.mockRestore();
  });
});
