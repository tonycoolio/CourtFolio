import { describe, expect, it } from 'vitest';
import { buildClubSetup, guessCurrency, peakDraftError, type ClubSetupForm } from './clubSetup';

const base: ClubSetupForm = {
  name: '  Lakeside Padel ',
  timezone: 'Europe/London',
  currency: 'gbp',
  courts: [{ name: 'Court 1', surface: 'Glass', price: '16' }, { name: '', surface: '', price: '' }],
  usesTiers: false,
  peaks: [],
  defaultTier: 'off_peak',
  requireApproval: true,
};

describe('buildClubSetup', () => {
  it('builds the database arguments, skipping empty court rows', () => {
    const r = buildClubSetup(base);
    expect(r).toEqual({
      ok: true,
      params: {
        p_name: 'Lakeside Padel', p_timezone: 'Europe/London', p_currency: 'gbp',
        p_courts: [{ name: 'Court 1', surface: 'Glass', price_cents: 1600 }],
        p_peak_periods: [], p_default_tier: 'peak', p_require_approval: true,
      },
    });
  });

  it('names unnamed priced courts and keeps free ones free', () => {
    const r = buildClubSetup({ ...base, courts: [{ name: '', surface: '', price: '12.50' }, { name: 'Practice', surface: '', price: '' }] });
    expect(r.ok && r.params.p_courts).toEqual([
      { name: 'Court 1', surface: '', price_cents: 1250 },
      { name: 'Practice', surface: '', price_cents: 0 },
    ]);
  });

  it('includes peak hours and the default tier when tiers are on', () => {
    const r = buildClubSetup({ ...base, usesTiers: true, peaks: [{ days: [5, 1, 3], start: '17:00', end: '21:00' }] });
    expect(r.ok && r.params.p_peak_periods).toEqual([{ days: [1, 3, 5], start_time: '17:00', end_time: '21:00' }]);
    expect(r.ok && r.params.p_default_tier).toBe('off_peak');
  });

  it('explains what to fix', () => {
    const err = (f: Partial<ClubSetupForm>) => { const r = buildClubSetup({ ...base, ...f }); return r.ok ? null : r.error; };
    expect(err({ name: ' ' })).toMatch(/name/);
    expect(err({ courts: [{ name: '', surface: '', price: '' }] })).toMatch(/at least one court/);
    expect(err({ courts: [{ name: 'A', surface: '', price: 'ten' }] })).toMatch(/A: enter a price/);
    expect(err({ courts: [{ name: 'A', surface: '', price: '' }, { name: 'a', surface: '', price: '' }] })).toMatch(/Two courts/);
    expect(err({ usesTiers: true, peaks: [] })).toMatch(/peak hours/);
    expect(err({ usesTiers: true, peaks: [{ days: [1], start: '21:00', end: '17:00' }] })).toMatch(/start before/);
  });
});

describe('peakDraftError', () => {
  it('checks days and times', () => {
    expect(peakDraftError({ days: [], start: '17:00', end: '21:00' })).toMatch(/day/);
    expect(peakDraftError({ days: [1], start: '5pm', end: '21:00' })).toMatch(/24-hour/);
    expect(peakDraftError({ days: [1], start: '17:00', end: '21:00' })).toBeNull();
  });
});

describe('guessCurrency', () => {
  it('uses the device region', () => {
    expect(guessCurrency('en-GB')).toBe('gbp');
    expect(guessCurrency('en-US')).toBe('usd');
    expect(guessCurrency('fr-FR')).toBe('eur');
    expect(guessCurrency('en')).toBe('gbp');
  });
});
