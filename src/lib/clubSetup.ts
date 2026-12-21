// The "Set up a new club" form: turns what the admin typed into the arguments for the
// create_club_with_setup() database function, or explains what needs fixing.
import { parsePrice } from './money';
import type { PeakPeriod } from './time';
import type { MemberTier } from './types';

export type CourtDraft = { name: string; surface: string; price: string };
export type PeakDraft = { days: number[]; start: string; end: string };

export type ClubSetupForm = {
  name: string;
  timezone: string;
  currency: string;
  courts: CourtDraft[];
  usesTiers: boolean;
  peaks: PeakDraft[];
  defaultTier: MemberTier;
  requireApproval: boolean;
};

export type ClubSetupParams = {
  p_name: string;
  p_timezone: string;
  p_currency: string;
  p_courts: { name: string; surface: string; price_cents: number }[];
  p_peak_periods: PeakPeriod[];
  p_default_tier: MemberTier;
  p_require_approval: boolean;
};

export const PEAK_PRESETS: (PeakDraft & { label: string })[] = [
  { label: 'Weekday evenings', days: [1, 2, 3, 4, 5], start: '17:00', end: '21:00' },
  { label: 'Weekday lunchtimes', days: [1, 2, 3, 4, 5], start: '12:00', end: '14:00' },
  { label: 'Weekend mornings', days: [6, 7], start: '08:00', end: '13:00' },
];

const HM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Problem with a peak-hours window, or null if it's fine. */
export function peakDraftError(p: PeakDraft): string | null {
  if (p.days.length === 0) return 'Pick at least one day for the peak hours.';
  if (!HM.test(p.start) || !HM.test(p.end)) return 'Use 24-hour times like 17:00 for peak hours.';
  if (p.start >= p.end) return 'Peak hours must start before they end.';
  return null;
}

const REGION_CURRENCY: Record<string, string> = {
  GB: 'gbp', US: 'usd', CA: 'cad', AU: 'aud', NZ: 'nzd', IE: 'eur', FR: 'eur', DE: 'eur', ES: 'eur',
  IT: 'eur', NL: 'eur', BE: 'eur', PT: 'eur', AT: 'eur', FI: 'eur', GR: 'eur', LU: 'eur',
};

/** A sensible starting currency from the device's region, e.g. en-GB -> gbp. */
export function guessCurrency(locale?: string): string {
  try {
    const tag = locale ?? Intl.DateTimeFormat().resolvedOptions().locale;
    const region = tag.split(/[-_]/).find((part, i) => i > 0 && /^[A-Z]{2}$/.test(part));
    return (region && REGION_CURRENCY[region]) || 'gbp';
  } catch {
    return 'gbp';
  }
}

export function buildClubSetup(form: ClubSetupForm): { ok: true; params: ClubSetupParams } | { ok: false; error: string } {
  const name = form.name.trim();
  if (name.length < 2) return { ok: false, error: 'Enter your club’s name.' };

  const courts = form.courts.filter((c) => c.name.trim() || c.price.trim());
  if (courts.length === 0) return { ok: false, error: 'Add at least one court.' };
  const p_courts: ClubSetupParams['p_courts'] = [];
  const seen = new Set<string>();
  for (const [i, c] of courts.entries()) {
    const courtName = c.name.trim() || `Court ${i + 1}`;
    if (seen.has(courtName.toLowerCase())) return { ok: false, error: `Two courts are called “${courtName}”. Give each court its own name.` };
    seen.add(courtName.toLowerCase());
    const price = parsePrice(c.price, form.currency);
    if (price === null) return { ok: false, error: `${courtName}: enter a price like 12 or 12.50, or leave it empty for free.` };
    p_courts.push({ name: courtName, surface: c.surface.trim(), price_cents: price });
  }

  const p_peak_periods: PeakPeriod[] = [];
  if (form.usesTiers) {
    for (const p of form.peaks) {
      const problem = peakDraftError(p);
      if (problem) return { ok: false, error: problem };
      p_peak_periods.push({ days: [...p.days].sort((a, b) => a - b), start_time: p.start, end_time: p.end });
    }
    if (p_peak_periods.length === 0) {
      return { ok: false, error: 'Add your peak hours, or turn off peak and off-peak memberships.' };
    }
  }

  return {
    ok: true,
    params: {
      p_name: name,
      p_timezone: form.timezone,
      p_currency: form.currency,
      p_courts,
      p_peak_periods,
      // Without tiers everyone is a peak member, i.e. can book any time.
      p_default_tier: form.usesTiers ? form.defaultTier : 'peak',
      p_require_approval: form.requireApproval,
    },
  };
}
