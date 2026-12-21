// Time helpers. Clubs have their own time zone; all booking times are stored in UTC.
// These run on iOS (Hermes) and web, using only Intl so no extra dependency is needed.

export type ClubHours = {
  timezone: string;
  open_time: string; // "07:00" or "07:00:00"
  close_time: string;
  slot_minutes: number;
};

export type Slot = { start: Date; end: Date; label: string };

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

/** Bookable slots for one club day, mirroring the rules enforced by book_court(). */
export function generateSlots(ymd: string, club: ClubHours): Slot[] {
  const open = toMinutes(club.open_time);
  const close = toMinutes(club.close_time);
  const slots: Slot[] = [];
  for (let t = open; t + club.slot_minutes <= close; t += club.slot_minutes) {
    const label = `${pad(Math.floor(t / 60))}:${pad(t % 60)}`;
    const start = zonedToUtc(ymd, label, club.timezone);
    const end = new Date(start.getTime() + club.slot_minutes * 60000);
    slots.push({ start, end, label });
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
