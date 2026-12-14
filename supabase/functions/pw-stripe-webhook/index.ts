// Pagewright: Stripe webhook. Records purchases, refunds and sellers' account status.
// Deploy with "Verify JWT" OFF (Stripe signs its requests instead; every request is checked).
// Secrets: STRIPE_SECRET_KEY, PW_FUNCTIONS_SECRET, and the signing secrets of the two Stripe
// webhook endpoints that point here:
//   STRIPE_WEBHOOK_SECRET          events on your account: checkout.session.completed,
//                                  checkout.session.async_payment_succeeded, charge.refunded,
//                                  charge.dispute.created, customer.subscription.created,
//                                  customer.subscription.updated, customer.subscription.deleted
//   STRIPE_CONNECT_WEBHOOK_SECRET  events on connected accounts: account.updated
import Stripe from 'npm:stripe@17.7.0';

// Secrets are trimmed (and stray quotes dropped), so a value pasted with a space or a line
// break still works.
const env = (name: string) => (Deno.env.get(name) || '').trim().replace(/^["']+|["']+$/g, '');
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!;
const SECRET = env('PW_FUNCTIONS_SECRET');
// Checks signatures, reads subscriptions from Stripe, and after a new plan's checkout ends the customer's other plans.
const stripe = new Stripe(env('STRIPE_SECRET_KEY') || 'sk_test_unset', { httpClient: Stripe.createFetchHttpClient() });
const SIGNING = [env('STRIPE_WEBHOOK_SECRET'), env('STRIPE_CONNECT_WEBHOOK_SECRET')].filter(Boolean) as string[];
const crypto = Stripe.createSubtleCryptoProvider();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function rpc(name: string, args: Record<string, unknown>) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: ANON, ...(ANON.startsWith('eyJ') ? { Authorization: `Bearer ${ANON}` } : {}), 'Content-Type': 'application/json', 'Content-Profile': 'pagewright', 'Accept-Profile': 'pagewright' },
    body: JSON.stringify({ secret: SECRET, ...args }),
  });
  if (!r.ok) throw new Error(`Database call ${name} failed (${r.status}): ${await r.text()}`);
}

const LIVE = /^(sk|rk)_live_/.test(env('STRIPE_SECRET_KEY'));
// What each plan costs, in US cents: keep in step with PRICES in pw-billing/index.ts. The plan an
// account gets is worked out from the price actually charged, never from metadata.
const PLAN_PRICES: { plan: string; interval: 'month' | 'year'; cents: number }[] = [
  { plan: 'starter', interval: 'month', cents: 900 }, { plan: 'starter', interval: 'year', cents: 9720 },
  { plan: 'pro', interval: 'month', cents: 2000 }, { plan: 'pro', interval: 'year', cents: 21600 },
];
const planOfSubscription = (sub: Stripe.Subscription) => {
  const items = sub.items.data;
  const price = items.length === 1 ? items[0].price : null;
  const hit = price && price.currency === 'usd' && price.recurring?.interval_count === 1
    ? PLAN_PRICES.find((p) => p.interval === price.recurring?.interval && p.cents === price.unit_amount) : null;
  return hit ? { plan: hit.plan, interval: hit.interval } : { plan: null, interval: null };
};

// The current state of a subscription straight from Stripe, so a late or repeated event cannot
// bring back an old state. Null when this key cannot see it (the other Stripe mode).
async function freshSubscription(id: string, live: boolean) {
  try { return await stripe.subscriptions.retrieve(id); } catch (err) {
    if (live !== LIVE) { console.error(`Skipped a ${live ? 'live' : 'test'}-mode subscription event.`); return null; }
    throw err;
  }
}

// Tells the database what Stripe says about a subscription; the database sets profiles.plan.
async function applySubscription(sub: Stripe.Subscription, live: boolean, force = false) {
  const customer = typeof sub.customer === 'string' ? sub.customer : sub.customer.id;
  const owner = sub.metadata?.owner || '';
  const { plan, interval } = planOfSubscription(sub);
  await rpc('billing_apply_subscription', {
    uid: UUID.test(owner) ? owner : null, customer, sub_id: sub.id,
    new_plan: plan, new_interval: interval, new_status: sub.status,
    period_end: sub.current_period_end ? new Date(sub.current_period_end * 1000).toISOString() : null,
    cancel_at_end: !!sub.cancel_at_period_end, live, force,
  });
}

async function verify(body: string, sig: string) {
  const why: string[] = [];
  for (const s of SIGNING) {
    try { return await stripe.webhooks.constructEventAsync(body, sig, s, undefined, crypto); }
    catch (err) { why.push(`secret ${why.length + 1} (${s.startsWith('whsec_') ? 'whsec_' : 'not whsec_'}, ${s.length} chars): ${(err as Error).message}`); }
  }
  // Logged (not returned) so the reason shows in the function's Logs.
  console.error(`Signature check failed with ${SIGNING.length} signing secret(s). ${why.join(' | ')}`);
  return null;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Use POST.', { status: 405 });
  const sig = req.headers.get('stripe-signature');
  if (!sig || !SECRET || !SIGNING.length) {
    console.error(`Not set up: signature header ${sig ? 'present' : 'missing'}, functions secret ${SECRET ? 'set' : 'missing'}, ${SIGNING.length} signing secret(s).`);
    return new Response('Not set up.', { status: 400 });
  }
  const event = await verify(await req.text(), sig);
  if (!event) return new Response('Bad signature.', { status: 400 });

  try {
    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded': {
        const s = event.data.object as Stripe.Checkout.Session;
        if (s.mode === 'subscription') {
          // A plan checkout: remember the customer, then apply the new subscription right away
          // (the customer.subscription.* events do the same, in either order).
          const owner = s.client_reference_id || s.metadata?.owner || '';
          const customer = typeof s.customer === 'string' ? s.customer : s.customer?.id;
          const subId = typeof s.subscription === 'string' ? s.subscription : s.subscription?.id;
          if (event.account) break; // billing is only ever on the platform account
          if (event.type === 'checkout.session.completed' && UUID.test(owner) && customer && subId) {
            await rpc('billing_record_customer', { uid: owner, customer, live: event.livemode });
            const sub = await freshSubscription(subId, event.livemode);
            // Only a checkout whose subscription is running right now switches a plan on and takes over
            // from any other plan. A late or resent event for an older, since-ended plan does nothing here.
            if (sub && ['active', 'trialing'].includes(sub.status)) {
              await applySubscription(sub, event.livemode, true);
              // One plan at a time: end every other running subscription of this customer now,
              // crediting the unused time to their balance.
              const all = await stripe.subscriptions.list({ customer, limit: 100 });
              for (const other of all.data) {
                if (other.id !== subId && ['active', 'trialing', 'past_due'].includes(other.status)) {
                  await stripe.subscriptions.cancel(other.id, { prorate: true, invoice_now: true });
                }
              }
            }
          }
          break;
        }
        if (s.payment_status !== 'paid') break;
        const pub = s.metadata?.pub_id || '';
        const buyer = s.metadata?.buyer || '';
        if (!UUID.test(pub) || !UUID.test(buyer) || !s.amount_total) break;
        await rpc('sales_record_purchase', {
          session_id: s.id, pub_id: pub, buyer_id: buyer, amount: s.amount_total, cur: s.currency || 'usd',
          fee: Number(s.metadata?.fee || 0), payment_intent: typeof s.payment_intent === 'string' ? s.payment_intent : s.payment_intent?.id || null,
          live: event.livemode,
        });
        break;
      }
      case 'charge.refunded': {
        const c = event.data.object as Stripe.Charge;
        // Access is taken back only when the whole payment is refunded.
        if (c.refunded && c.payment_intent) {
          await rpc('sales_mark_refunded', { payment_intent: typeof c.payment_intent === 'string' ? c.payment_intent : c.payment_intent.id });
        }
        break;
      }
      case 'charge.dispute.created': {
        // A chargeback takes access back, like a refund.
        const d = event.data.object as Stripe.Dispute;
        if (d.payment_intent) {
          await rpc('sales_mark_refunded', { payment_intent: typeof d.payment_intent === 'string' ? d.payment_intent : d.payment_intent.id });
        }
        break;
      }
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted': {
        if (event.account) break; // billing is only ever on the platform account
        const sub = await freshSubscription((event.data.object as Stripe.Subscription).id, event.livemode);
        if (sub) await applySubscription(sub, event.livemode);
        break;
      }
      case 'account.updated': {
        const a = event.data.object as Stripe.Account;
        await rpc('sales_update_account', { acct: a.id, charges: !!a.charges_enabled, details: !!a.details_submitted });
        break;
      }
    }
  } catch (err) {
    console.error(err);
    // A 500 makes Stripe retry later.
    return new Response('Could not record the event.', { status: 500 });
  }
  return new Response(JSON.stringify({ received: true }), { headers: { 'Content-Type': 'application/json' } });
});
