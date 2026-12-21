// Wiring for the edge functions: real Stripe and Supabase clients behind the interfaces
// payments-core.ts expects. Runs on Deno (Supabase Edge Functions).
import Stripe from 'npm:stripe@23.4.0';
import { createClient, type SupabaseClient } from 'jsr:@supabase/supabase-js@2';
import type { Config, Deps, PayableBooking, PaymentAccount, Store } from './payments-core.ts';

export function env(name: string, fallback?: string): string {
  const v = Deno.env.get(name) ?? fallback;
  if (v === undefined) throw new Error(`Missing environment variable ${name}`);
  return v;
}

export function makeStripe(): Stripe {
  // STRIPE_API_HOST etc. point the SDK at stripe-mock for local testing only.
  const host = Deno.env.get('STRIPE_API_HOST');
  return new Stripe(env('STRIPE_SECRET_KEY'), {
    httpClient: Stripe.createFetchHttpClient(),
    ...(host ? { host, port: Deno.env.get('STRIPE_API_PORT') ?? '12111', protocol: (Deno.env.get('STRIPE_API_PROTOCOL') ?? 'http') as 'http' } : {}),
  });
}

export function serviceClient(): SupabaseClient {
  return createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });
}

export function config(): Config {
  return {
    siteUrl: env('SITE_URL').replace(/\/$/, ''),
    platformFeePercent: Number(Deno.env.get('PLATFORM_FEE_PERCENT') ?? '0') || 0,
  };
}

function check<T>(r: { data: T; error: unknown }): T {
  if (r.error) throw r.error;
  return r.data;
}

export function supabaseStore(db: SupabaseClient): Store {
  return {
    async isClubAdmin(userId, clubId) {
      const row = check(await db.from('club_members').select('role, status')
        .eq('club_id', clubId).eq('user_id', userId).maybeSingle());
      return row?.role === 'admin' && row?.status === 'active';
    },
    async getClubName(clubId) {
      return check(await db.from('clubs').select('name').eq('id', clubId).maybeSingle())?.name ?? null;
    },
    async getPaymentAccount(clubId) {
      return check(await db.from('club_payment_accounts')
        .select('stripe_account_id, charges_enabled, details_submitted').eq('club_id', clubId).maybeSingle()) as PaymentAccount | null;
    },
    async savePaymentAccount(clubId, a) {
      check(await db.from('club_payment_accounts').upsert({ club_id: clubId, ...a, updated_at: new Date().toISOString() }));
    },
    async updateAccountByStripeId(stripeAccountId, s) {
      check(await db.from('club_payment_accounts').update({ ...s, updated_at: new Date().toISOString() })
        .eq('stripe_account_id', stripeAccountId));
    },
    async getBooking(bookingId) {
      const r = check(await db.from('bookings')
        .select('id, club_id, user_id, status, price_cents, currency, starts_at, hold_expires_at, refund_status, stripe_payment_intent_id, courts(name), clubs(name, timezone)')
        .eq('id', bookingId).maybeSingle()) as Record<string, any> | null;
      if (!r) return null;
      const { courts, clubs, ...rest } = r;
      return { ...rest, court_name: courts?.name ?? 'Court', club_name: clubs?.name ?? 'Club', club_timezone: clubs?.timezone ?? 'UTC' } as PayableBooking;
    },
    async listRequestedRefunds(clubId) {
      const rows = check(await db.from('bookings').select('id').eq('club_id', clubId).eq('refund_status', 'requested'));
      return (rows ?? []).map((r: { id: string }) => r.id);
    },
    async setCheckoutSession(bookingId, sessionId) {
      check(await db.from('bookings').update({ stripe_checkout_session_id: sessionId }).eq('id', bookingId));
    },
    async markPaid(bookingId, sessionId, paymentIntentId, amount) {
      return check(await db.rpc('mark_booking_paid', {
        p_booking: bookingId, p_session: sessionId, p_payment_intent: paymentIntentId, p_amount: amount,
      })) as 'confirmed' | 'refund';
    },
    async expireHold(bookingId, sessionId) {
      check(await db.rpc('expire_booking_hold', { p_booking: bookingId, p_session: sessionId }));
    },
    async markRefunded(bookingId, ok) {
      check(await db.rpc('mark_booking_refunded', { p_booking: bookingId, p_ok: ok }));
    },
  };
}

export function deps(): Deps {
  return { stripe: makeStripe() as unknown as Deps['stripe'], store: supabaseStore(serviceClient()), config: config() };
}

export const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
}
