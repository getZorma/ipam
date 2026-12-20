import { can } from '@/server/authz/can';
import type { Actor } from '@/server/authz/types';
import type { PrefixCapabilities } from '@/components/ipam/prefix/types';

/** Bedienführung: was der Akteur grundsätzlich darf. Maßgeblich bleiben die Services. */
export function prefixCapabilities(actor: Actor): PrefixCapabilities {
  return {
    canWrite: can(actor, 'prefix.write'),
    canAllocate: can(actor, 'prefix.allocate'),
    canNextFree: can(actor, 'prefix.next_free'),
    canCreateNetwork: can(actor, 'prefix.write'),
  };
}
