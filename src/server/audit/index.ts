import 'server-only';
import { buildDiff, buildSnapshot } from './diff';
import { record } from './record';

/** `audit.record(tx, actor, entry)` · `audit.diff(before, after)` · `audit.snapshot(kind, value)` */
export const audit = { record, diff: buildDiff, snapshot: buildSnapshot };

export { record, buildDiff, buildSnapshot };
