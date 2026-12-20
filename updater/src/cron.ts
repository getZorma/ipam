/**
 * Minimaler Cron-Parser (5 Felder, UTC) für `BACKUP_CRON`: Minute Stunde Tag Monat Wochentag.
 * Unterstützt `*`, Listen `a,b`, Bereiche `a-b`, Schritte `*\/n` bzw. `a-b/n`; Wochentag 0–7 (0/7 = So).
 */
export interface CronSchedule {
  minutes: Set<number>;
  hours: Set<number>;
  days: Set<number>;
  months: Set<number>;
  weekdays: Set<number>;
  dayRestricted: boolean;
  weekdayRestricted: boolean;
}

function parseField(field: string, min: number, max: number): Set<number> {
  const out = new Set<number>();
  for (const part of field.split(',')) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part);
    if (!m) throw new Error(`Ungültiges Cron-Feld: ${field}`);
    const step = m[2] ? Number(m[2]) : 1;
    if (step < 1) throw new Error(`Ungültige Schrittweite: ${field}`);
    let lo = min;
    let hi = max;
    if (m[1] !== '*') {
      const [a, b] = m[1]!.split('-').map(Number) as [number, number | undefined];
      lo = a;
      hi = b ?? (m[2] ? max : a);
    }
    if (lo < min || hi > max || lo > hi)
      throw new Error(`Cron-Wert außerhalb des Bereichs: ${field}`);
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

export function parseCron(expression: string): CronSchedule {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) throw new Error('Cron-Ausdruck braucht 5 Felder');
  const [mi, h, d, mo, wd] = fields as [string, string, string, string, string];
  const weekdays = parseField(wd, 0, 7);
  if (weekdays.has(7)) weekdays.add(0);
  return {
    minutes: parseField(mi, 0, 59),
    hours: parseField(h, 0, 23),
    days: parseField(d, 1, 31),
    months: parseField(mo, 1, 12),
    weekdays,
    dayRestricted: d !== '*',
    weekdayRestricted: wd !== '*',
  };
}

function matchesDay(s: CronSchedule, date: Date): boolean {
  const dom = s.days.has(date.getUTCDate());
  const dow = s.weekdays.has(date.getUTCDay());
  // Klassische Cron-Semantik: sind beide eingeschränkt, genügt eines.
  if (s.dayRestricted && s.weekdayRestricted) return dom || dow;
  return dom && dow;
}

/** Nächster Zeitpunkt (> `after`, volle Minute, UTC). */
export function nextRun(schedule: CronSchedule, after: Date): Date {
  const t = new Date(after.getTime());
  t.setUTCSeconds(0, 0);
  t.setUTCMinutes(t.getUTCMinutes() + 1);
  const limit = after.getTime() + 366 * 24 * 60 * 60 * 1000;
  while (t.getTime() <= limit) {
    if (!schedule.months.has(t.getUTCMonth() + 1) || !matchesDay(schedule, t)) {
      t.setUTCDate(t.getUTCDate() + 1);
      t.setUTCHours(0, 0, 0, 0);
      continue;
    }
    if (!schedule.hours.has(t.getUTCHours())) {
      t.setUTCHours(t.getUTCHours() + 1, 0, 0, 0);
      continue;
    }
    if (!schedule.minutes.has(t.getUTCMinutes())) {
      t.setUTCMinutes(t.getUTCMinutes() + 1, 0, 0);
      continue;
    }
    return t;
  }
  throw new Error('Cron-Ausdruck trifft innerhalb eines Jahres nie zu');
}
