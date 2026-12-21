import { describe, expect, it } from 'vitest';
import { addDays, dayLabel, dayRange, describePeakPeriod, generateSlots, isoWeekday, isPeakSlot, timeInZone, tzOffsetMinutes, ymdInZone, zonedToUtc } from './time';

describe('time zones', () => {
  it('computes offsets across daylight saving', () => {
    expect(tzOffsetMinutes(new Date('2026-01-15T12:00:00Z'), 'Europe/London')).toBe(0);
    expect(tzOffsetMinutes(new Date('2026-07-15T12:00:00Z'), 'Europe/London')).toBe(60);
    expect(tzOffsetMinutes(new Date('2026-07-15T12:00:00Z'), 'America/New_York')).toBe(-240);
    expect(tzOffsetMinutes(new Date('2026-01-15T12:00:00Z'), 'Australia/Sydney')).toBe(660);
  });

  it('converts club wall-clock time to UTC', () => {
    expect(zonedToUtc('2026-07-15', '10:00', 'Europe/London').toISOString()).toBe('2026-07-15T09:00:00.000Z');
    expect(zonedToUtc('2026-01-15', '10:00', 'Europe/London').toISOString()).toBe('2026-01-15T10:00:00.000Z');
    expect(zonedToUtc('2026-12-21', '07:30', 'Australia/Sydney').toISOString()).toBe('2026-12-20T20:30:00.000Z');
    // Day the clocks go forward in London (29 Mar 2026, 01:00 -> 02:00)
    expect(zonedToUtc('2026-03-29', '09:00', 'Europe/London').toISOString()).toBe('2026-03-29T08:00:00.000Z');
  });

  it('formats instants in the club zone', () => {
    const d = new Date('2026-12-20T20:30:00Z');
    expect(ymdInZone(d, 'Australia/Sydney')).toBe('2026-12-21');
    expect(timeInZone(d, 'Australia/Sydney')).toBe('07:30');
  });
});

describe('dates', () => {
  it('adds days across month and year ends', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  });
  it('labels days', () => {
    expect(dayLabel('2026-12-21')).toBe('Mon 21 Dec');
  });
  it('gives day bounds in the club zone', () => {
    const r = dayRange('2026-07-15', 'Europe/London');
    expect(r.from.toISOString()).toBe('2026-07-14T23:00:00.000Z');
    expect(r.to.toISOString()).toBe('2026-07-15T23:00:00.000Z');
  });
});

describe('generateSlots', () => {
  const club = { timezone: 'Europe/London', open_time: '07:00:00', close_time: '22:00:00', slot_minutes: 60 };
  it('creates hourly slots within opening hours', () => {
    const slots = generateSlots('2026-07-15', club);
    expect(slots).toHaveLength(15);
    expect(slots[0].label).toBe('07:00');
    expect(slots[0].start.toISOString()).toBe('2026-07-15T06:00:00.000Z');
    expect(slots.at(-1)!.label).toBe('21:00');
    expect(slots.at(-1)!.end.toISOString()).toBe('2026-07-15T21:00:00.000Z');
  });
  it('drops a final slot that would overrun closing time', () => {
    const slots = generateSlots('2026-07-15', { ...club, open_time: '08:00', close_time: '10:00', slot_minutes: 90 });
    expect(slots.map((s) => s.label)).toEqual(['08:00']);
  });
  it('supports 30 minute slots', () => {
    expect(generateSlots('2026-07-15', { ...club, slot_minutes: 30 })).toHaveLength(30);
  });
});

describe('peak hours', () => {
  const periods = [
    { days: [1, 2, 3, 4, 5], start_time: '17:00:00', end_time: '21:00:00' },
    { days: [6, 7], start_time: '08:00', end_time: '13:00' },
  ];
  it('finds ISO weekdays', () => {
    expect(isoWeekday('2026-12-21')).toBe(1); // Monday
    expect(isoWeekday('2026-12-27')).toBe(7); // Sunday
  });
  it('matches the database rule, including the edges', () => {
    // 2026-12-23 is a Wednesday, 2026-12-26 a Saturday
    expect(isPeakSlot('2026-12-23', '18:00', '19:00', periods)).toBe(true);
    expect(isPeakSlot('2026-12-23', '16:30', '17:30', periods)).toBe(true);
    expect(isPeakSlot('2026-12-23', '16:00', '17:00', periods)).toBe(false);
    expect(isPeakSlot('2026-12-23', '21:00', '22:00', periods)).toBe(false);
    expect(isPeakSlot('2026-12-26', '09:00', '10:00', periods)).toBe(true);
    expect(isPeakSlot('2026-12-26', '18:00', '19:00', periods)).toBe(false);
    expect(isPeakSlot('2026-12-23', '18:00', '19:00', [])).toBe(false);
  });
  it('marks generated slots', () => {
    const club = { timezone: 'Europe/London', open_time: '07:00', close_time: '22:00', slot_minutes: 60 };
    const peak = generateSlots('2026-12-23', club, periods).filter((s) => s.peak).map((s) => s.label);
    expect(peak).toEqual(['17:00', '18:00', '19:00', '20:00']);
  });
  it('describes periods', () => {
    expect(describePeakPeriod(periods[0])).toBe('Mon–Fri 17:00–21:00');
    expect(describePeakPeriod(periods[1])).toBe('Sat, Sun 08:00–13:00');
    expect(describePeakPeriod({ days: [1, 3, 5, 6, 7], start_time: '18:00', end_time: '20:00' })).toBe('Mon, Wed, Fri–Sun 18:00–20:00');
  });
});
