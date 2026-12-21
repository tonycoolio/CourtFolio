// Payment logic shared by the `payments` and `stripe-webhook` edge functions.
// It has no imports: Stripe and the database are passed in, so it can be unit tested
// (payments-core.test.ts) without either.

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

// The small part of the Stripe SDK this code uses.
export interface StripeLike {
  accounts: {
    create(params: Record<string, unknown>): Promise<{ id: string }>;
    retrieve(id: string): Promise<{ id: string; charges_enabled: boolean; details_submitted: boolean }>;
    createLoginLink(id: string): Promise<{ url: string }>;
  };
  accountLinks: { create(params: Record<string, unknown>): Promise<{ url: string }> };
  checkout: {
    sessions: { create(params: Record<string, unknown>): Promise<{ id: string; url: string | null }> };
  };
  refunds: {
    create(params: Record<string, unknown>, options?: { idempotencyKey?: string }): Promise<{ id: string }>;
  };
}

export type PaymentAccount = { stripe_account_id: string; charges_enabled: boolean; details_submitted: boolean };

export type PayableBooking = {
  id: string;
  club_id: string;
  user_id: string | null;
  status: string;
  price_cents: number;
  currency: string | null;
  starts_at: string;
  hold_expires_at: string | null;
  refund_status: string | null;
  stripe_payment_intent_id: string | null;
  court_name: string;
  club_name: string;
  club_timezone: string;
};

export interface Store {
  isClubAdmin(userId: string, clubId: string): Promise<boolean>;
  getClubName(clubId: string): Promise<string | null>;
  getPaymentAccount(clubId: string): Promise<PaymentAccount | null>;
  savePaymentAccount(clubId: string, account: PaymentAccount): Promise<void>;
  updateAccountByStripeId(stripeAccountId: string, status: Omit<PaymentAccount, 'stripe_account_id'>): Promise<void>;
  getBooking(bookingId: string): Promise<PayableBooking | null>;
  listRequestedRefunds(clubId: string): Promise<string[]>;
  setCheckoutSession(bookingId: string, sessionId: string): Promise<void>;
  markPaid(bookingId: string, sessionId: string, paymentIntentId: string, amount: number): Promise<'confirmed' | 'refund'>;
  expireHold(bookingId: string, sessionId: string): Promise<void>;
  markRefunded(bookingId: string, ok: boolean): Promise<void>;
}

export type Config = {
  /** Public address of the web app, e.g. https://book.example.com (no trailing slash). */
  siteUrl: string;
  /** Optional cut the app operator keeps from each payment, 0–50. */
  platformFeePercent: number;
};

export type Deps = { stripe: StripeLike; store: Store; config: Config; now?: () => Date };

type User = { id: string; email?: string | null };

/** Where Stripe sends people back to. `app` sends them on into the phone app. */
export function returnUrl(config: Config, p: { kind: 'booking' | 'connect'; club: string; status: string; app: boolean }) {
  const q = new URLSearchParams({ kind: p.kind, club: p.club, status: p.status, app: p.app ? '1' : '0' });
  return `${config.siteUrl}/payment-complete?${q.toString()}`;
}

async function requireAdmin(deps: Deps, user: User, clubId: string) {
  if (!clubId || !(await deps.store.isClubAdmin(user.id, clubId))) {
    throw new HttpError(403, 'Only club admins can manage payments');
  }
}

/** Starts (or resumes) Stripe onboarding for a club. Returns the Stripe page to open. */
export async function connectClub(deps: Deps, user: User, clubId: string, app: boolean): Promise<string> {
  await requireAdmin(deps, user, clubId);
  let account = await deps.store.getPaymentAccount(clubId);
  if (!account) {
    const clubName = await deps.store.getClubName(clubId);
    const created = await deps.stripe.accounts.create({
      type: 'express',
      email: user.email ?? undefined,
      business_profile: { name: clubName ?? undefined },
      capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
      metadata: { club_id: clubId },
    });
    account = { stripe_account_id: created.id, charges_enabled: false, details_submitted: false };
    await deps.store.savePaymentAccount(clubId, account);
  }
  const link = await deps.stripe.accountLinks.create({
    account: account.stripe_account_id,
    type: 'account_onboarding',
    refresh_url: returnUrl(deps.config, { kind: 'connect', club: clubId, status: 'retry', app }),
    return_url: returnUrl(deps.config, { kind: 'connect', club: clubId, status: 'done', app }),
  });
  return link.url;
}

/** Re-reads the club's Stripe account so the app knows whether it can take payments. */
export async function refreshClubAccount(deps: Deps, user: User, clubId: string): Promise<PaymentAccount | null> {
  await requireAdmin(deps, user, clubId);
  const account = await deps.store.getPaymentAccount(clubId);
  if (!account) return null;
  const s = await deps.stripe.accounts.retrieve(account.stripe_account_id);
  const updated = { stripe_account_id: account.stripe_account_id, charges_enabled: s.charges_enabled, details_submitted: s.details_submitted };
  await deps.store.savePaymentAccount(clubId, updated);
  return updated;
}

/** A sign-in link to the club's Stripe Express dashboard (payouts, payments, refunds). */
export async function clubDashboard(deps: Deps, user: User, clubId: string): Promise<string> {
  await requireAdmin(deps, user, clubId);
  const account = await deps.store.getPaymentAccount(clubId);
  if (!account?.details_submitted) throw new HttpError(400, 'Finish setting up Stripe first');
  return (await deps.stripe.accounts.createLoginLink(account.stripe_account_id)).url;
}

export function describeSlot(b: Pick<PayableBooking, 'starts_at' | 'club_timezone'>) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: b.club_timezone, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  }).format(new Date(b.starts_at));
}

/** Creates a Stripe Checkout page for a booking that is being held for payment. */
export async function createCheckout(deps: Deps, user: User, bookingId: string, app: boolean): Promise<string> {
  const now = (deps.now ?? (() => new Date()))();
  const b = await deps.store.getBooking(bookingId);
  if (!b || b.user_id !== user.id) throw new HttpError(404, 'Booking not found');
  if (b.status === 'confirmed') throw new HttpError(409, 'This booking is already paid');
  if (b.status !== 'pending_payment' || !b.hold_expires_at || new Date(b.hold_expires_at) <= now) {
    throw new HttpError(409, 'The hold on this slot has lapsed. Please book it again.');
  }
  if (!b.currency || b.price_cents <= 0) throw new HttpError(409, 'This booking has nothing to pay');
  const account = await deps.store.getPaymentAccount(b.club_id);
  if (!account?.charges_enabled) throw new HttpError(409, 'This club is not set up to take payments yet');

  const fee = Math.round((b.price_cents * Math.min(Math.max(deps.config.platformFeePercent, 0), 50)) / 100);
  const nowSec = Math.floor(now.getTime() / 1000);
  // Stripe requires Checkout to stay open 30 min–24 h. A payment that lands after the
  // hold lapses is still honoured if the slot is free, and refunded if not.
  const expiresAt = Math.max(Math.floor(new Date(b.hold_expires_at).getTime() / 1000), nowSec + 31 * 60);

  const session = await deps.stripe.checkout.sessions.create({
    mode: 'payment',
    line_items: [{
      quantity: 1,
      price_data: {
        currency: b.currency,
        unit_amount: b.price_cents,
        product_data: { name: `${b.court_name} booking`, description: `${b.club_name} · ${describeSlot(b)}` },
      },
    }],
    customer_email: user.email ?? undefined,
    client_reference_id: b.id,
    metadata: { booking_id: b.id, club_id: b.club_id },
    payment_intent_data: {
      metadata: { booking_id: b.id, club_id: b.club_id },
      transfer_data: { destination: account.stripe_account_id },
      ...(fee > 0 ? { application_fee_amount: fee } : {}),
    },
    expires_at: expiresAt,
    success_url: returnUrl(deps.config, { kind: 'booking', club: b.club_id, status: 'success', app }),
    cancel_url: returnUrl(deps.config, { kind: 'booking', club: b.club_id, status: 'cancelled', app }),
  });
  if (!session.url) throw new HttpError(502, 'Stripe did not return a payment page');
  await deps.store.setCheckoutSession(b.id, session.id);
  return session.url;
}

async function refundPaymentIntent(deps: Deps, paymentIntent: string, idempotencyKey: string) {
  return deps.stripe.refunds.create(
    { payment_intent: paymentIntent, reason: 'requested_by_customer', reverse_transfer: true, refund_application_fee: true },
    { idempotencyKey },
  );
}

/**
 * Issues the Stripe refund for a cancelled paid booking. Safe for anyone to trigger: it
 * only acts when the database has already decided a refund is due.
 */
export async function processRefund(deps: Deps, bookingId: string): Promise<'refunded' | 'failed' | 'none'> {
  const b = await deps.store.getBooking(bookingId);
  if (!b || b.refund_status !== 'requested') return 'none';
  if (!b.stripe_payment_intent_id) {
    await deps.store.markRefunded(b.id, false);
    return 'failed';
  }
  try {
    await refundPaymentIntent(deps, b.stripe_payment_intent_id, `refund-booking-${b.id}`);
  } catch (e) {
    // A request Stripe rejects outright will never succeed; anything else (network, rate
    // limit) is left as requested so the next attempt retries it.
    if ((e as { type?: string }).type === 'StripeInvalidRequestError') {
      await deps.store.markRefunded(b.id, false);
      return 'failed';
    }
    throw e;
  }
  await deps.store.markRefunded(b.id, true);
  return 'refunded';
}

/** Retries every refund still due in a club. Admin only. */
export async function processClubRefunds(deps: Deps, user: User, clubId: string) {
  await requireAdmin(deps, user, clubId);
  const ids = await deps.store.listRequestedRefunds(clubId);
  const results: Record<string, string> = {};
  for (const id of ids) results[id] = await processRefund(deps, id).catch(() => 'requested');
  return results;
}

type StripeEvent = { id: string; type: string; data: { object: Record<string, unknown> } };

/** Applies a verified Stripe webhook event. Returns a short description for the logs. */
export async function handleStripeEvent(deps: Deps, event: StripeEvent): Promise<string> {
  const obj = event.data.object as Record<string, any>;
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded': {
      const bookingId = obj.metadata?.booking_id;
      if (!bookingId) return 'ignored: not a booking';
      if (obj.payment_status !== 'paid') return 'waiting: payment not yet settled';
      const paymentIntent = typeof obj.payment_intent === 'string' ? obj.payment_intent : obj.payment_intent?.id;
      const result = await deps.store.markPaid(bookingId, obj.id, paymentIntent, obj.amount_total ?? 0);
      if (result === 'refund' && paymentIntent) {
        await refundPaymentIntent(deps, paymentIntent, `refund-session-${obj.id}`);
        return `refunded: booking ${bookingId} could not be confirmed`;
      }
      return `${result}: booking ${bookingId}`;
    }
    case 'checkout.session.expired':
    case 'checkout.session.async_payment_failed': {
      const bookingId = obj.metadata?.booking_id;
      if (!bookingId) return 'ignored: not a booking';
      await deps.store.expireHold(bookingId, obj.id);
      return `expired: booking ${bookingId}`;
    }
    case 'account.updated': {
      await deps.store.updateAccountByStripeId(obj.id, {
        charges_enabled: Boolean(obj.charges_enabled),
        details_submitted: Boolean(obj.details_submitted),
      });
      return `account ${obj.id} updated`;
    }
    default:
      return `ignored: ${event.type}`;
  }
}
