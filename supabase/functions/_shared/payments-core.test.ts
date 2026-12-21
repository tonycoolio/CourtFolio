// Runs under vitest (npm test). payments-core.ts has no imports, so Node can load it.
import Stripe from 'stripe';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  connectClub, createCheckout, handleStripeEvent, HttpError, processClubRefunds, processRefund, refreshClubAccount, returnUrl,
  type Deps, type PayableBooking, type PaymentAccount, type Store,
} from './payments-core';

const NOW = new Date('2026-07-15T09:00:00Z');
const admin = { id: 'admin', email: 'admin@example.com' };
const member = { id: 'member', email: 'member@example.com' };

function booking(over: Partial<PayableBooking> = {}): PayableBooking {
  return {
    id: 'b1', club_id: 'club1', user_id: 'member', status: 'pending_payment', price_cents: 1200, currency: 'gbp',
    starts_at: '2026-07-16T17:00:00Z', hold_expires_at: '2026-07-15T09:35:00Z', refund_status: null,
    stripe_payment_intent_id: null, court_name: 'Court 1', club_name: 'Riverside', club_timezone: 'Europe/London',
    ...over,
  };
}

function setup() {
  const calls: { method: string; args: unknown[] }[] = [];
  const log = (method: string) => (...args: unknown[]) => { calls.push({ method, args }); };
  const state = {
    accounts: new Map<string, PaymentAccount>(),
    bookings: new Map<string, PayableBooking>([['b1', booking()]]),
    markPaidResult: 'confirmed' as 'confirmed' | 'refund',
    refundError: null as null | { type: string },
  };
  const store: Store = {
    isClubAdmin: async (u, c) => u === 'admin' && c === 'club1',
    getClubName: async () => 'Riverside',
    getPaymentAccount: async (c) => state.accounts.get(c) ?? null,
    savePaymentAccount: async (c, a) => { state.accounts.set(c, a); },
    updateAccountByStripeId: async (...a) => log('updateAccount')(...a),
    getBooking: async (id) => state.bookings.get(id) ?? null,
    listRequestedRefunds: async () => [...state.bookings.values()].filter((b) => b.refund_status === 'requested').map((b) => b.id),
    setCheckoutSession: async (...a) => log('setCheckoutSession')(...a),
    markPaid: async (...a) => { log('markPaid')(...a); return state.markPaidResult; },
    expireHold: async (...a) => log('expireHold')(...a),
    markRefunded: async (id, ok) => {
      log('markRefunded')(id, ok);
      const b = state.bookings.get(id);
      if (b) b.refund_status = ok ? 'refunded' : 'failed';
    },
  };
  const stripe: Deps['stripe'] = {
    accounts: {
      create: async (p) => { log('accounts.create')(p); return { id: 'acct_1' }; },
      retrieve: async (id) => ({ id, charges_enabled: true, details_submitted: true }),
      createLoginLink: async () => ({ url: 'https://connect.stripe.com/express/login' }),
    },
    accountLinks: { create: async (p) => { log('accountLinks.create')(p); return { url: 'https://connect.stripe.com/setup/x' }; } },
    checkout: { sessions: { create: async (p) => { log('sessions.create')(p); return { id: 'cs_1', url: 'https://checkout.stripe.com/c/pay/cs_1' }; } } },
    refunds: {
      create: async (p, o) => {
        log('refunds.create')(p, o);
        if (state.refundError) throw state.refundError;
        return { id: 're_1' };
      },
    },
  };
  const deps: Deps = { stripe, store, config: { siteUrl: 'https://book.example.com', platformFeePercent: 0 }, now: () => NOW };
  const called = (m: string) => calls.filter((c) => c.method === m);
  return { deps, state, called };
}

let t: ReturnType<typeof setup>;
beforeEach(() => { t = setup(); });

describe('connectClub', () => {
  it('lets only admins connect Stripe', async () => {
    await expect(connectClub(t.deps, member, 'club1', false)).rejects.toMatchObject({ status: 403 });
  });

  it('creates an Express account once and returns an onboarding link', async () => {
    const url = await connectClub(t.deps, admin, 'club1', true);
    expect(url).toBe('https://connect.stripe.com/setup/x');
    expect(t.state.accounts.get('club1')).toEqual({ stripe_account_id: 'acct_1', charges_enabled: false, details_submitted: false });
    expect(t.called('accounts.create')[0].args[0]).toMatchObject({ type: 'express', metadata: { club_id: 'club1' } });
    expect(t.called('accountLinks.create')[0].args[0]).toMatchObject({
      account: 'acct_1',
      return_url: 'https://book.example.com/payment-complete?kind=connect&club=club1&status=done&app=1',
    });
    await connectClub(t.deps, admin, 'club1', true);
    expect(t.called('accounts.create')).toHaveLength(1);
  });
});

describe('refreshClubAccount', () => {
  it('updates readiness but never changes which account the club is paid into', async () => {
    t.state.accounts.set('club1', { stripe_account_id: 'acct_club', charges_enabled: false, details_submitted: false });
    t.deps.stripe.accounts.retrieve = async () => ({ id: 'acct_other', charges_enabled: true, details_submitted: true });
    expect(await refreshClubAccount(t.deps, admin, 'club1')).toEqual({ stripe_account_id: 'acct_club', charges_enabled: true, details_submitted: true });
    await expect(refreshClubAccount(t.deps, member, 'club1')).rejects.toMatchObject({ status: 403 });
  });
});

describe('createCheckout', () => {
  beforeEach(() => {
    t.state.accounts.set('club1', { stripe_account_id: 'acct_club', charges_enabled: true, details_submitted: true });
  });

  it('creates a Checkout page paying the club', async () => {
    const url = await createCheckout(t.deps, member, 'b1', false);
    expect(url).toBe('https://checkout.stripe.com/c/pay/cs_1');
    const p = t.called('sessions.create')[0].args[0] as Record<string, any>;
    expect(p.line_items[0].price_data).toMatchObject({ currency: 'gbp', unit_amount: 1200 });
    expect(p.line_items[0].price_data.product_data.name).toBe('Court 1 booking');
    expect(p.line_items[0].price_data.product_data.description).toBe('Riverside · Thu 16 Jul, 18:00');
    expect(p.payment_intent_data.transfer_data).toEqual({ destination: 'acct_club' });
    expect(p.payment_intent_data.application_fee_amount).toBeUndefined();
    expect(p.metadata).toEqual({ booking_id: 'b1', club_id: 'club1' });
    // Checkout closes when the 35-minute hold ends.
    expect(p.expires_at).toBe(Date.parse('2026-07-15T09:35:00Z') / 1000);
    expect(p.success_url).toBe(returnUrl(t.deps.config, { kind: 'booking', club: 'club1', status: 'success', app: false }));
    expect(t.called('setCheckoutSession')[0].args).toEqual(['b1', 'cs_1']);
  });

  it('keeps Checkout open at least 31 minutes, as Stripe requires', async () => {
    t.state.bookings.set('b1', booking({ hold_expires_at: '2026-07-15T09:10:00Z' }));
    await createCheckout(t.deps, member, 'b1', false);
    expect((t.called('sessions.create')[0].args[0] as any).expires_at).toBe(NOW.getTime() / 1000 + 31 * 60);
  });

  it('takes the platform fee when one is configured', async () => {
    t.deps.config.platformFeePercent = 5;
    await createCheckout(t.deps, member, 'b1', false);
    expect((t.called('sessions.create')[0].args[0] as any).payment_intent_data.application_fee_amount).toBe(60);
  });

  it('refuses other people\'s bookings, paid bookings and lapsed holds', async () => {
    await expect(createCheckout(t.deps, admin, 'b1', false)).rejects.toMatchObject({ status: 404 });
    t.state.bookings.set('b1', booking({ status: 'confirmed' }));
    await expect(createCheckout(t.deps, member, 'b1', false)).rejects.toThrow('already paid');
    t.state.bookings.set('b1', booking({ hold_expires_at: '2026-07-15T08:59:00Z' }));
    await expect(createCheckout(t.deps, member, 'b1', false)).rejects.toThrow('lapsed');
  });

  it('refuses when the club cannot take payments', async () => {
    t.state.accounts.set('club1', { stripe_account_id: 'acct_club', charges_enabled: false, details_submitted: true });
    await expect(createCheckout(t.deps, member, 'b1', false)).rejects.toBeInstanceOf(HttpError);
  });
});

describe('refunds', () => {
  it('refunds a requested booking once, reversing the transfer to the club', async () => {
    t.state.bookings.set('b1', booking({ status: 'cancelled', refund_status: 'requested', stripe_payment_intent_id: 'pi_1' }));
    expect(await processRefund(t.deps, 'b1')).toBe('refunded');
    expect(t.called('refunds.create')[0].args).toEqual([
      { payment_intent: 'pi_1', reason: 'requested_by_customer', reverse_transfer: true, refund_application_fee: true },
      { idempotencyKey: 'refund-booking-b1' },
    ]);
    expect(await processRefund(t.deps, 'b1')).toBe('none');
    expect(t.called('refunds.create')).toHaveLength(1);
  });

  it('does nothing for bookings with no refund due', async () => {
    t.state.bookings.set('b1', booking({ status: 'confirmed', stripe_payment_intent_id: 'pi_1' }));
    expect(await processRefund(t.deps, 'b1')).toBe('none');
    expect(t.called('refunds.create')).toHaveLength(0);
  });

  it('marks refunds Stripe rejects as failed, but leaves transient errors to retry', async () => {
    t.state.bookings.set('b1', booking({ status: 'cancelled', refund_status: 'requested', stripe_payment_intent_id: 'pi_1' }));
    t.state.refundError = { type: 'StripeConnectionError' };
    await expect(processRefund(t.deps, 'b1')).rejects.toBeTruthy();
    expect(t.state.bookings.get('b1')!.refund_status).toBe('requested');
    t.state.refundError = { type: 'StripeInvalidRequestError' };
    expect(await processRefund(t.deps, 'b1')).toBe('failed');
  });

  it('lets admins retry all due refunds in their club', async () => {
    t.state.bookings.set('b1', booking({ status: 'cancelled', refund_status: 'requested', stripe_payment_intent_id: 'pi_1' }));
    await expect(processClubRefunds(t.deps, member, 'club1')).rejects.toMatchObject({ status: 403 });
    expect(await processClubRefunds(t.deps, admin, 'club1')).toEqual({ b1: 'refunded' });
  });
});

describe('handleStripeEvent', () => {
  const completed = (over: Record<string, unknown> = {}) => ({
    id: 'evt_1', type: 'checkout.session.completed',
    data: { object: { id: 'cs_1', payment_status: 'paid', payment_intent: 'pi_1', amount_total: 1200, metadata: { booking_id: 'b1' }, ...over } },
  });

  it('confirms the booking when Checkout is paid', async () => {
    expect(await handleStripeEvent(t.deps, completed())).toBe('confirmed: booking b1');
    expect(t.called('markPaid')[0].args).toEqual(['b1', 'cs_1', 'pi_1', 1200]);
    expect(t.called('refunds.create')).toHaveLength(0);
  });

  it('refunds when the database cannot honour the payment', async () => {
    t.state.markPaidResult = 'refund';
    expect(await handleStripeEvent(t.deps, completed())).toMatch(/^refunded/);
    expect(t.called('refunds.create')[0].args[1]).toEqual({ idempotencyKey: 'refund-session-cs_1' });
  });

  it('waits for delayed payment methods to settle', async () => {
    expect(await handleStripeEvent(t.deps, completed({ payment_status: 'unpaid' }))).toMatch(/^waiting/);
    expect(t.called('markPaid')).toHaveLength(0);
  });

  it('releases the hold when Checkout expires', async () => {
    await handleStripeEvent(t.deps, { id: 'evt_2', type: 'checkout.session.expired', data: { object: { id: 'cs_1', metadata: { booking_id: 'b1' } } } });
    expect(t.called('expireHold')[0].args).toEqual(['b1', 'cs_1']);
  });

  it('tracks connected account readiness', async () => {
    await handleStripeEvent(t.deps, { id: 'evt_3', type: 'account.updated', data: { object: { id: 'acct_1', charges_enabled: true, details_submitted: true } } });
    expect(t.called('updateAccount')[0].args).toEqual(['acct_1', { charges_enabled: true, details_submitted: true }]);
  });

  it('ignores unrelated events', async () => {
    expect(await handleStripeEvent(t.deps, { id: 'e', type: 'customer.created', data: { object: {} } })).toBe('ignored: customer.created');
    expect(await handleStripeEvent(t.deps, completed({ metadata: {} }))).toBe('ignored: not a booking');
  });
});

describe('webhook signatures', () => {
  // The edge function verifies with the same Stripe SDK call; check a forged payload fails.
  const stripe = new Stripe('sk_test_x');
  const secret = 'whsec_test';
  const payload = JSON.stringify(completedEvent());
  function completedEvent() { return { id: 'evt_1', type: 'checkout.session.completed', data: { object: {} } }; }

  it('accepts a correctly signed event and rejects a forged one', async () => {
    const header = await stripe.webhooks.generateTestHeaderStringAsync({ payload, secret });
    const provider = Stripe.createSubtleCryptoProvider();
    await expect(stripe.webhooks.constructEventAsync(payload, header, secret, undefined, provider)).resolves.toMatchObject({ id: 'evt_1' });
    await expect(stripe.webhooks.constructEventAsync(payload.replace('evt_1', 'evt_2'), header, secret, undefined, provider)).rejects.toThrow();
  });
});
