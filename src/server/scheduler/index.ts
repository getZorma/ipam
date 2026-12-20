/** Liste aller periodischen Aufgaben (AP-00). Neue Jobs trägt der Koordinator ein. */
import 'server-only';
import { auditRetentionJob } from './jobs/audit-retention';
import { importExpiryJob } from './jobs/import-expiry';
import { rateLimitCleanupJob } from './jobs/rate-limit-cleanup';
import { sessionCleanupJob } from './jobs/session-cleanup';
import { updateCheckJob } from './jobs/update-check';
import type { ScheduledJob } from './types';

export type { ScheduledJob } from './types';

export const SCHEDULED_JOBS: readonly ScheduledJob[] = [
  sessionCleanupJob,
  rateLimitCleanupJob,
  updateCheckJob,
  auditRetentionJob,
  importExpiryJob,
];
