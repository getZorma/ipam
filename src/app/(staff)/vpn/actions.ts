'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { idSchema, versionSchema } from '@/server/contracts/common';
import {
  createVpnPoolInputSchema,
  createVpnTunnelInputSchema,
  updateVpnTunnelInputSchema,
} from '@/server/contracts/vpn';
import { authedAction } from '@/server/http';
import { vpnService } from '@/server/services';

const refresh = () => revalidatePath('/vpn', 'layout');

/** Tunnel anlegen (Transfernetz automatisch, manuell oder keins). */
export const createTunnelAction = authedAction(
  { permission: 'vpn.write', audience: 'staff', input: createVpnTunnelInputSchema },
  async ({ actor }, input) => {
    const tunnel = await vpnService.createTunnel(actor, input);
    refresh();
    return { id: tunnel.id };
  },
);

/** Tunnel ändern (vollständiger Zielzustand mit Version). */
export const updateTunnelAction = authedAction(
  {
    permission: 'vpn.write',
    audience: 'staff',
    input: z.strictObject({ id: idSchema, tunnel: updateVpnTunnelInputSchema }),
  },
  async ({ actor }, input) => {
    const tunnel = await vpnService.updateTunnel(actor, input.id, input.tunnel);
    refresh();
    return { id: tunnel.id, version: tunnel.version };
  },
);

/** Stillgelegten Tunnel löschen; gibt das Transfernetz frei. */
export const deleteTunnelAction = authedAction(
  {
    permission: 'vpn.write',
    audience: 'staff',
    input: z.strictObject({ id: idSchema, version: versionSchema }),
  },
  async ({ actor }, input) => {
    await vpnService.deleteTunnel(actor, input.id, { version: input.version });
    refresh();
    return { id: input.id };
  },
);

/** Pool anlegen (bestehender Container oder neuer über CIDR). */
export const createPoolAction = authedAction(
  { permission: 'vpn.write', audience: 'staff', input: createVpnPoolInputSchema },
  async ({ actor }, input) => {
    const pool = await vpnService.createPool(actor, input);
    refresh();
    return { id: pool.id };
  },
);

/** Pool löschen (nur ohne Tunnel; der Container bleibt). */
export const deletePoolAction = authedAction(
  { permission: 'vpn.write', audience: 'staff', input: z.strictObject({ id: idSchema }) },
  async ({ actor }, input) => {
    await vpnService.deletePool(actor, input.id);
    refresh();
    return { id: input.id };
  },
);

/** Pool als Standard seiner Familie setzen. */
export const setDefaultPoolAction = authedAction(
  { permission: 'vpn.write', audience: 'staff', input: z.strictObject({ id: idSchema }) },
  async ({ actor }, input) => {
    await vpnService.updatePool(actor, input.id, { isDefault: true });
    refresh();
    return { id: input.id };
  },
);
