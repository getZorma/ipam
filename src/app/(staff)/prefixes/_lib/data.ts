import 'server-only';
import type { StaffActor } from '@/server/authz/types';
import type { ProblemDetails } from '@/server/contracts/problem';
import type { PrefixStaffDto } from '@/server/contracts/prefixes';
import { isAppError } from '@/server/errors';
import { prefixService } from '@/server/services';

/**
 * Kinder eines Prefix (`null` = oberste Ebene) mit Auslastung. Der Standortfilter lässt
 * standortlose Prefixe als Kontext stehen und blendet Prefixe anderer Standorte aus.
 */
export async function loadChildren(
  actor: StaffActor,
  parentId: number | null,
  filter: { family?: 4 | 6; siteId?: number },
): Promise<PrefixStaffDto[]> {
  const items = await prefixService.children(actor, parentId, {
    family: filter.family,
    withUsage: true,
  });
  const { siteId } = filter;
  return siteId === undefined ? items : items.filter((p) => !p.site || p.site.id === siteId);
}

export const forbiddenProblem: ProblemDetails = {
  type: 'urn:zorma-ipam:problem:forbidden',
  title: 'Nicht erlaubt',
  status: 403,
  code: 'forbidden',
};

export const isCode = (error: unknown, code: string): boolean =>
  isAppError(error) && error.code === code;
