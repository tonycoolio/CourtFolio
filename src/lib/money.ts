// Prices are stored in the currency's minor unit (pence, cents; yen have none).

export function minorDigits(currency: string): number {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency: currency.toUpperCase() }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

/** "£12", "£12.50", "€8.75". Whole amounts drop the decimals to stay short in the grid. */
export function formatPrice(minor: number, currency: string, locale?: string): string {
  const digits = minorDigits(currency);
  const major = minor / 10 ** digits;
  const whole = minor % 10 ** digits === 0;
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency', currency: currency.toUpperCase(),
      minimumFractionDigits: whole ? 0 : digits, maximumFractionDigits: digits,
    }).format(major);
  } catch {
    return `${major.toFixed(whole ? 0 : digits)} ${currency.toUpperCase()}`;
  }
}

/** The amount someone typed ("12", "12.5", "£12.50") in minor units, or null if invalid. Empty = free. */
export function parsePrice(text: string, currency: string): number | null {
  const cleaned = text.replace(/[^\d.,]/g, '').replace(',', '.');
  if (cleaned === '') return text.trim() === '' ? 0 : null;
  const digits = minorDigits(currency);
  const pattern = digits === 0 ? /^\d+$/ : new RegExp(`^\\d+(\\.\\d{1,${digits}})?$`);
  if (!pattern.test(cleaned)) return null;
  return Math.round(Number(cleaned) * 10 ** digits);
}

/** The price as plain text for an input field, e.g. 1250 -> "12.50". */
export function priceInputValue(minor: number, currency: string): string {
  if (!minor) return '';
  const digits = minorDigits(currency);
  return (minor / 10 ** digits).toFixed(digits);
}
