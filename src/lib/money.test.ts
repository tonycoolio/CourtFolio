import { describe, expect, it } from 'vitest';
import { formatPrice, minorDigits, parsePrice, priceInputValue } from './money';

describe('money', () => {
  it('knows minor units per currency', () => {
    expect(minorDigits('gbp')).toBe(2);
    expect(minorDigits('jpy')).toBe(0);
  });
  it('formats prices compactly', () => {
    expect(formatPrice(1200, 'gbp', 'en-GB')).toBe('£12');
    expect(formatPrice(1250, 'gbp', 'en-GB')).toBe('£12.50');
    expect(formatPrice(875, 'eur', 'en-IE')).toBe('€8.75');
    expect(formatPrice(1500, 'jpy', 'en-US')).toBe('¥1,500');
  });
  it('parses what admins type', () => {
    expect(parsePrice('12', 'gbp')).toBe(1200);
    expect(parsePrice('12.5', 'gbp')).toBe(1250);
    expect(parsePrice('£12.50', 'gbp')).toBe(1250);
    expect(parsePrice('12,50', 'eur')).toBe(1250);
    expect(parsePrice('', 'gbp')).toBe(0);
    expect(parsePrice('12.555', 'gbp')).toBeNull();
    expect(parsePrice('abc', 'gbp')).toBeNull();
    expect(parsePrice('1500', 'jpy')).toBe(1500);
    expect(parsePrice('15.5', 'jpy')).toBeNull();
  });
  it('round-trips into input fields', () => {
    expect(priceInputValue(1250, 'gbp')).toBe('12.50');
    expect(priceInputValue(0, 'gbp')).toBe('');
  });
});
