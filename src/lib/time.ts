// Time helpers. Clubs have their own time zone; all booking times are stored in UTC.
// These run on iOS (Hermes) and web, using only Intl so no extra dependency is needed.

export type ClubHours = {
  timezone: string;
  open_time: string; // "07:00" or "07:00:00"
  close_time: string;
  slot_minutes: number;
};

/** A window of peak hours; days are ISO weekdays (1 = Monday ... 7 = Sunday). */
export type PeakPeriod = { days: number[]; start_time: string; end_time: string };

export type Slot = { start: Date; end: Date; label: string; peak: boolean };

const formatterCache = new Map<string, Intl.DateTimeFormat>();
function partsFormatter(tz: string) {
  let f = formatterCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatterCache.set(tz, f);
  }
  return f;
}

function zonedParts(date: Date, tz: string) {
  const out: Record<string, number> = {};
  for (const p of partsFormatter(tz).formatToParts(date)) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return out as { year: number; month: number; day: number; hour: number; minute: number; second: number };
}

/** Minutes the zone is ahead of UTC at the given instant (e.g. +60 for London in summer). */
export function tzOffsetMinutes(date: Date, tz: string): number {
  const p = zonedParts(date, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(date.getTime() / 1000) * 1000) / 60000);
}

/** Converts a wall-clock date + time in a zone to the real instant. */
export function zonedToUtc(ymd: string, hm: string, tz: string): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  const [h, mi] = hm.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, h, mi);
  let result = guess - tzOffsetMinutes(new Date(guess), tz) * 60000;
  // Second pass corrects guesses that straddle a daylight-saving change.
  result = guess - tzOffsetMinutes(new Date(result), tz) * 60000;
  return new Date(result);
}

const pad = (n: number) => String(n).padStart(2, '0');

/** "YYYY-MM-DD" for the given instant in the zone. */
export function ymdInZone(date: Date, tz: string): string {
  const p = zonedParts(date, tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** "HH:mm" for the given instant in the zone. */
export function timeInZone(date: Date, tz: string): string {
  const p = zonedParts(date, tz);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

export function addDays(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** Short label like "Mon 22 Dec" for a YYYY-MM-DD date. */
export function dayLabel(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const t = new Date(Date.UTC(y, m - 1, d));
  return `${days[t.getUTCDay()]} ${d} ${months[m - 1]}`;
}

function toMinutes(hm: string) {
  const [h, m] = hm.split(':').map(Number);
  return h * 60 + m;
}

/** ISO weekday (1 = Monday ... 7 = Sunday) of a YYYY-MM-DD date. */
export function isoWeekday(ymd: string): number {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay() || 7;
}

/**
 * Whether a slot (club wall-clock times on one day) overlaps the club's peak hours.
 * Mirrors is_peak_slot() in the database, which enforces it.
 */
export function isPeakSlot(ymd: string, startHm: string, endHm: string, periods: PeakPeriod[]): boolean {
  const day = isoWeekday(ymd);
  const start = toMinutes(startHm);
  const end = toMinutes(endHm);
  return periods.some((p) => p.days.includes(day) && toMinutes(p.start_time) < end && toMinutes(p.end_time) > start);
}

/** Short description like "Mon–Fri 17:00–21:00". */
export function describePeakPeriod(p: PeakPeriod): string {
  const names = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const days = [...p.days].sort((a, b) => a - b);
  const runs: string[] = [];
  for (let i = 0; i < days.length; i++) {
    let j = i;
    while (j + 1 < days.length && days[j + 1] === days[j] + 1) j++;
    runs.push(j - i >= 2 ? `${names[days[i]]}–${names[days[j]]}` : days.slice(i, j + 1).map((d) => names[d]).join(', '));
    i = j;
  }
  return `${runs.join(', ')} ${p.start_time.slice(0, 5)}–${p.end_time.slice(0, 5)}`;
}

/** Bookable slots for one club day, mirroring the rules enforced by book_court(). */
export function generateSlots(ymd: string, club: ClubHours, peakPeriods: PeakPeriod[] = []): Slot[] {
  const open = toMinutes(club.open_time);
  const close = toMinutes(club.close_time);
  const slots: Slot[] = [];
  for (let t = open; t + club.slot_minutes <= close; t += club.slot_minutes) {
    const label = `${pad(Math.floor(t / 60))}:${pad(t % 60)}`;
    const start = zonedToUtc(ymd, label, club.timezone);
    const end = new Date(start.getTime() + club.slot_minutes * 60000);
    const endLabel = `${pad(Math.floor((t + club.slot_minutes) / 60))}:${pad((t + club.slot_minutes) % 60)}`;
    slots.push({ start, end, label, peak: isPeakSlot(ymd, label, endLabel, peakPeriods) });
  }
  return slots;
}

/** The instants bounding a club day, for querying that day's bookings. */
export function dayRange(ymd: string, tz: string): { from: Date; to: Date } {
  return { from: zonedToUtc(ymd, '00:00', tz), to: zonedToUtc(addDays(ymd, 1), '00:00', tz) };
}

export function overlaps(aStart: Date, aEnd: Date, bStart: Date, bEnd: Date) {
  return aStart < bEnd && bStart < aEnd;
}
