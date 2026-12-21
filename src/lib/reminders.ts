// Booking reminders, delivered as local notifications scheduled on the phone.
//
// The phone keeps its own schedule, so it is rebuilt from the server whenever the app
// starts, returns to the foreground, or the member books or cancels. Bookings made on the
// web or another device are picked up on the next sync. Browsers get no reminders.

import { ensurePermission, notificationsSupported, replaceScheduled } from './notifications';
import { supabase } from './supabase';
import { dayLabel, timeInZone, ymdInZone } from './time';
import type { ScheduledReminder } from './types';

export { ensurePermission };

export const REMINDER_CHOICES = [
  { minutes: 0, label: 'Off' },
  { minutes: 15, label: '15 min' },
  { minutes: 30, label: '30 min' },
  { minutes: 60, label: '1 hour' },
  { minutes: 120, label: '2 hours' },
  { minutes: 1440, label: '1 day' },
] as const;

/** iOS keeps at most 64 pending local notifications per app; stay under it. */
export const MAX_SCHEDULED = 50;
const ID_PREFIX = 'booking-reminder-';

export type ReminderBooking = {
  id: string;
  club_id: string;
  starts_at: string;
  ends_at: string;
  courts: { name: string } | null;
  clubs: { name: string; timezone: string } | null;
};

export type PlannedReminder = ScheduledReminder;

function leadText(minutes: number) {
  if (minutes >= 1440 && minutes % 1440 === 0) return minutes === 1440 ? 'tomorrow' : `in ${minutes / 1440} days`;
  if (minutes >= 60 && minutes % 60 === 0) return minutes === 60 ? 'in 1 hour' : `in ${minutes / 60} hours`;
  return `in ${minutes} minutes`;
}

/** Works out which reminders should exist. Pure, so it can be unit tested. */
export function planReminders(bookings: ReminderBooking[], minutesBefore: number, now = new Date()): PlannedReminder[] {
  if (minutesBefore <= 0) return [];
  return bookings
    .map((b) => {
      const start = new Date(b.starts_at);
      const tz = b.clubs?.timezone ?? 'UTC';
      const court = b.courts?.name ?? 'your court';
      const when = `${timeInZone(start, tz)}–${timeInZone(new Date(b.ends_at), tz)}`;
      const sameDay = minutesBefore < 1440;
      return {
        identifier: `${ID_PREFIX}${b.id}`,
        fireAt: new Date(start.getTime() - minutesBefore * 60000),
        title: `${court} ${leadText(minutesBefore)}`,
        body: `${b.clubs?.name ?? 'Your club'} · ${sameDay ? '' : `${dayLabel(ymdInZone(start, tz))}, `}${when}`,
        url: `/club/${b.club_id}/my-bookings`,
      };
    })
    .filter((r) => r.fireAt > now)
    .sort((a, b) => a.fireAt.getTime() - b.fireAt.getTime())
    .slice(0, MAX_SCHEDULED);
}

export const remindersSupported = notificationsSupported;

let running: Promise<void> | null = null;

/**
 * Rebuilds this phone's reminder schedule from the member's upcoming bookings.
 * With `prompt`, asks for notification permission first if it hasn't been asked.
 */
export function syncReminders(userId: string, opts: { prompt?: boolean } = {}): Promise<void> {
  if (!remindersSupported) return Promise.resolve();
  // Chain syncs so two overlapping runs can't interleave cancel/schedule calls.
  const next = (running ?? Promise.resolve()).then(() => doSync(userId, opts.prompt ?? false)).catch((e) => {
    console.warn('Could not sync booking reminders', e);
  });
  running = next;
  return next;
}

async function doSync(userId: string, prompt: boolean) {
  // On any fetch error, throw rather than fall through: an offline sync must not wipe reminders.
  const { data: profile, error: profileError } = await supabase
    .from('profiles').select('reminder_minutes').eq('id', userId).single();
  if (profileError) throw profileError;
  const minutes = profile.reminder_minutes ?? 0;

  let planned: PlannedReminder[] = [];
  if (minutes > 0 && (await ensurePermission(prompt))) {
    const { data, error } = await supabase
      .from('bookings')
      .select('id, club_id, starts_at, ends_at, courts(name), clubs(name, timezone)')
      .eq('user_id', userId)
      .eq('kind', 'member')
      .eq('status', 'confirmed')
      .gt('starts_at', new Date().toISOString())
      .order('starts_at')
      .limit(MAX_SCHEDULED * 2);
    if (error) throw error;
    planned = planReminders((data as unknown as ReminderBooking[]) ?? [], minutes);
  }

  await replaceScheduled(ID_PREFIX, planned);
}

/** Removes every reminder from this phone, e.g. on sign-out. */
export async function clearReminders() {
  if (remindersSupported) await replaceScheduled(ID_PREFIX, []);
}
