import type { ActionResult } from '@/server/contracts/problem';

/** Server Action als Prop (Komponenten importieren nichts aus `src/app`). */
export type VpnAction<T> = (input: unknown) => Promise<ActionResult<T>>;

export interface SiteOption {
  id: number;
  code: string;
  name: string;
}

export interface PoolOption {
  id: number;
  name: string;
  family: 4 | 6;
  cidr: string;
  isDefault: boolean;
}
