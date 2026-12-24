// POST /functions/v1/payments   { action, ... }   (signed-in users only)
//   connect      { club_id, app }  -> { url }  Stripe onboarding for a club (admins)
//   account      { club_id }       -> { account } refresh the club's Stripe status (admins)
//   dashboard    { club_id }       -> { url }  Stripe Express dashboard (admins)
//   checkout     { booking_id, app } -> { url } pay for a held booking (the booker)
//   refund       { booking_id }    -> { result } issue a refund the database has requested
//   refund-club  { club_id }       -> { results } retry all due refunds in a club (admins)
import { createClient } from 'jsr:@supabase/supabase-js@2';
import {
  clubDashboard, connectClub, createCheckout, HttpError, processClubRefunds, processRefund, refreshClubAccount,
} from '../_shared/payments-core.ts';
import { corsHeaders, deps, env, json } from '../_shared/runtime.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  try {
    const authClient = createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), {
      global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
      auth: { persistSession: false },
    });
    const { data: { user } } = await authClient.auth.getUser();
    if (!user) throw new HttpError(401, 'Please sign in');

    const body = await req.json().catch(() => ({}));
    const d = deps();
    const app = Boolean(body.app);
    switch (body.action) {
      case 'connect': return json({ url: await connectClub(d, user, body.club_id, app) });
      case 'account': return json({ account: await refreshClubAccount(d, user, body.club_id) });
      case 'dashboard': return json({ url: await clubDashboard(d, user, body.club_id) });
      case 'checkout': return json({ url: await createCheckout(d, user, body.booking_id, app) });
      case 'refund': return json({ result: await processRefund(d, body.booking_id) });
      case 'refund-club': return json({ results: await processClubRefunds(d, user, body.club_id) });
      default: throw new HttpError(400, 'Unknown action');
    }
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error(e);
    const message = (e as { type?: string; message?: string }).type?.startsWith('Stripe')
      ? `Payment provider error: ${(e as Error).message}` : 'Something went wrong. Please try again.';
    return json({ error: message }, 500);
  }
});
