// POST /functions/v1/stripe-webhook — called by Stripe, not the app. Verifies the
// signature, then applies the event. Register this URL in the Stripe dashboard for:
// checkout.session.completed, checkout.session.expired,
// checkout.session.async_payment_succeeded, checkout.session.async_payment_failed,
// and (Connect events) account.updated.
import Stripe from 'npm:stripe@23.4.0';
import { handleStripeEvent } from '../_shared/payments-core.ts';
import { deps, env } from '../_shared/runtime.ts';

const cryptoProvider = Stripe.createSubtleCryptoProvider();

Deno.serve(async (req) => {
  const signature = req.headers.get('Stripe-Signature');
  if (!signature) return new Response('Missing signature', { status: 400 });
  const body = await req.text();
  const d = deps();
  let event;
  try {
    event = await (d.stripe as unknown as Stripe).webhooks.constructEventAsync(
      body, signature, env('STRIPE_WEBHOOK_SECRET'), undefined, cryptoProvider,
    );
  } catch (e) {
    console.warn('Bad Stripe signature', (e as Error).message);
    return new Response('Invalid signature', { status: 400 });
  }
  try {
    const result = await handleStripeEvent(d, event as never);
    console.log(event.type, event.id, result);
    return new Response(JSON.stringify({ received: true, result }), { headers: { 'Content-Type': 'application/json' } });
  } catch (e) {
    // A 500 makes Stripe retry the event later.
    console.error('Failed to handle', event.type, event.id, e);
    return new Response('Handler error', { status: 500 });
  }
});
