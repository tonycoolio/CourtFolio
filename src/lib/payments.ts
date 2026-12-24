// Court fees: talks to the `payments` edge function and opens Stripe's pages.
// On iPhone Stripe opens in a secure in-app browser that closes itself when Stripe
// sends the member back (via /payment-complete, which hands over to courtfolio://).
// On the web the page simply navigates to Stripe and back.
import * as WebBrowser from 'expo-web-browser';
import { Platform } from 'react-native';
import { supabase } from './supabase';

const inApp = Platform.OS !== 'web';

export async function callPayments<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('payments', { body: { ...body, app: inApp } });
  if (error) {
    let message = error.message;
    try {
      const parsed = await (error as { context?: Response }).context?.json();
      if (parsed?.error) message = parsed.error;
    } catch {
      // keep the generic message
    }
    throw new Error(message);
  }
  return data as T;
}

/** Opens a Stripe page. On iPhone, resolves once the member is back in the app. */
export async function openStripePage(url: string): Promise<void> {
  if (!inApp) {
    window.location.assign(url);
    return new Promise(() => {}); // the page is navigating away
  }
  await WebBrowser.openAuthSessionAsync(url, 'courtfolio://');
}

/** Sends the member to Stripe Checkout to pay for a held booking. */
export async function payForBooking(bookingId: string): Promise<void> {
  const { url } = await callPayments<{ url: string }>({ action: 'checkout', booking_id: bookingId });
  await openStripePage(url);
}

/** Asks the server to issue a refund the database has just requested. Retried later if it fails. */
export function issueRefund(bookingId: string): void {
  callPayments({ action: 'refund', booking_id: bookingId }).catch((e) => console.warn('Refund will be retried', e));
}

/** Re-reads bookings a few times after returning from Stripe, while the webhook lands. */
export async function refreshAfterPayment(reload: () => Promise<unknown>) {
  for (const delay of [0, 1500, 4000]) {
    await new Promise((r) => setTimeout(r, delay));
    await reload();
  }
}
