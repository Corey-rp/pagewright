// Pagewright: Stripe webhook. Records purchases, refunds and sellers' account status.
// Deploy with "Verify JWT" OFF (Stripe signs its requests instead; every request is checked).
// Secrets: STRIPE_SECRET_KEY, PW_FUNCTIONS_SECRET, and the signing secrets of the two Stripe
// webhook endpoints that point here:
//   STRIPE_WEBHOOK_SECRET          events on your account: checkout.session.completed,
//                                  checkout.session.async_payment_succeeded, charge.refunded,
//                                  charge.dispute.created
//   STRIPE_CONNECT_WEBHOOK_SECRET  events on connected accounts: account.updated
import Stripe from 'npm:stripe@17.7.0';

// Secrets are trimmed (and stray quotes dropped), so a value pasted with a space or a line
// break still works.
const env = (name: string) => (Deno.env.get(name) || '').trim().replace(/^["']+|["']+$/g, '');
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!;
const SECRET = env('PW_FUNCTIONS_SECRET');
// Only used to check signatures; no API calls are made with it.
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
