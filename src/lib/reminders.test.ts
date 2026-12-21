import { describe, expect, it, vi } from 'vitest';

vi.mock('./supabase', () => ({ supabase: {} }));

const { planReminders, MAX_SCHEDULED } = await import('./reminders');

const club = { name: 'Riverside Tennis Club', timezone: 'Europe/London' };
const booking = (id: string, startsAt: string, minutes = 60) => ({
  id,
  club_id: 'club-1',
  starts_at: startsAt,
  ends_at: new Date(new Date(startsAt).getTime() + minutes * 60000).toISOString(),
  courts: { name: 'Court 2' },
  clubs: club,
});

describe('planReminders', () => {
  const now = new Date('2026-07-15T08:00:00Z');

  it('schedules a reminder the chosen time before each booking', () => {
    const [r] = planReminders([booking('b1', '2026-07-15T17:00:00Z')], 60, now);
    expect(r.identifier).toBe('booking-reminder-b1');
    expect(r.fireAt.toISOString()).toBe('2026-07-15T16:00:00.000Z');
    expect(r.title).toBe('Court 2 in 1 hour');
    // 17:00 UTC is 18:00 in London in July
    expect(r.body).toBe('Riverside Tennis Club · 18:00–19:00');
    expect(r.url).toBe('/club/club-1/my-bookings');
  });

  it('includes the date for day-before reminders', () => {
    const [r] = planReminders([booking('b1', '2026-07-16T17:00:00Z')], 1440, now);
    expect(r.title).toBe('Court 2 tomorrow');
    expect(r.body).toBe('Riverside Tennis Club · Thu 16 Jul, 18:00–19:00');
  });

  it('words other lead times naturally', () => {
    expect(planReminders([booking('b', '2026-07-15T17:00:00Z')], 15, now)[0].title).toBe('Court 2 in 15 minutes');
    expect(planReminders([booking('b', '2026-07-15T17:00:00Z')], 120, now)[0].title).toBe('Court 2 in 2 hours');
  });

  it('skips reminders whose time has already passed', () => {
    // Booking at 08:30 with a 1-hour reminder would have fired at 07:30.
    expect(planReminders([booking('b1', '2026-07-15T08:30:00Z')], 60, now)).toEqual([]);
  });

  it('returns nothing when reminders are off', () => {
    expect(planReminders([booking('b1', '2026-07-15T17:00:00Z')], 0, now)).toEqual([]);
  });

  it('keeps the soonest reminders under the iOS limit, in order', () => {
    const many = Array.from({ length: 80 }, (_, i) =>
      booking(`b${i}`, new Date(Date.UTC(2026, 6, 16 + (79 - i), 10)).toISOString()));
    const planned = planReminders(many, 60, now);
    expect(planned).toHaveLength(MAX_SCHEDULED);
    expect(planned[0].identifier).toBe('booking-reminder-b79');
    expect(planned.every((r, i) => i === 0 || r.fireAt >= planned[i - 1].fireAt)).toBe(true);
  });
});
