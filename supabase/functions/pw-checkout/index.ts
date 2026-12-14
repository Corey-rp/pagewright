// Pagewright: start a Stripe Checkout for one publication. The buyer must be signed in.
// Deploy with "Verify JWT" ON. Secrets: STRIPE_SECRET_KEY, PW_FUNCTIONS_SECRET, optional
// PW_SITE_URLS and PW_FEE_PERCENT (default 5). The price comes from the database, never the browser.
// Payment goes to the publisher's connected account; Pagewright keeps the application fee.
import Stripe from 'npm:stripe@17.7.0';

// Secrets are trimmed (and stray quotes dropped), so a value pasted with a space or a line
// break still works.
const env = (name: string) => (Deno.env.get(name) || '').trim().replace(/^["']+|["']+$/g, '');
const SITES = (Deno.env.get('PW_SITE_URLS') || 'https://corey-rp.github.io/pagewright/,http://localhost:5188/')
  .split(',').map((s) => s.trim()).filter(Boolean);
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!;
const SECRET = env('PW_FUNCTIONS_SECRET');
const KEY = env('STRIPE_SECRET_KEY');
// Pagewright's share, plus Stripe's card fee: with destination charges Stripe takes its fee from
// the platform, so the application fee covers it (estimate; set to match your Stripe pricing).
const FEE = Math.min(Math.max(Number(Deno.env.get('PW_FEE_PERCENT') ?? 5), 0), 50);
const CARD_PERCENT = Math.min(Math.max(Number(Deno.env.get('PW_CARD_FEE_PERCENT') ?? 2.9), 0), 10);
const CARD_FIXED = Math.min(Math.max(Number(Deno.env.get('PW_CARD_FEE_FIXED') ?? 30), 0), 100);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIVE = /^(sk|rk)_live_/.test(KEY);
// Created only when a key is set, so a missing secret gives a clear error instead of a crash.
const stripe = KEY ? new Stripe(KEY, { httpClient: Stripe.createFetchHttpClient() }) : (null as unknown as Stripe);

function cors(req: Request) {
  const origin = req.headers.get('origin') || '';
  const ok = SITES.some((s) => new URL(s).origin === origin);
  return {
    'Access-Control-Allow-Origin': ok ? origin : new URL(SITES[0]).origin,
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
}
const json = (req: Request, body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(req), 'Content-Type': 'application/json' } });

async function rpc(name: string, args: Record<string, unknown>) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: ANON, ...(ANON.startsWith('eyJ') ? { Authorization: `Bearer ${ANON}` } : {}), 'Content-Type': 'application/json', 'Content-Profile': 'pagewright', 'Accept-Profile': 'pagewright' },
    body: JSON.stringify({ secret: SECRET, ...args }),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`Database call ${name} failed (${r.status})`);
  return text ? JSON.parse(text) : null;
}

async function currentUser(req: Request) {
  const auth = req.headers.get('authorization') || '';
  const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: ANON, Authorization: auth } });
  if (!r.ok) return null;
  const u = await r.json();
  return u?.id ? { id: u.id as string, email: (u.email as string) || undefined } : null;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors(req) });
  if (req.method !== 'POST') return json(req, { error: 'Use POST.' }, 405);
  if (!KEY || !SECRET) return json(req, { error: 'Sales are not set up yet.' }, 503);
  if (LIVE && Deno.env.get('PW_LIVE') !== 'yes') {
    return json(req, { error: 'Live payments are switched off.' }, 503);
  }
  try {
    const user = await currentUser(req);
    if (!user) return json(req, { error: 'Sign in to buy.' }, 401);
    const { pub_id = '', site = '' } = await req.json().catch(() => ({}));
    if (!UUID.test(pub_id)) return json(req, { error: 'Unknown publication.' }, 400);
    if (!SITES.includes(site)) return json(req, { error: 'Unknown site address.' }, 400);

    const info = await rpc('sales_checkout_info', { pub_id, buyer_id: user.id, live: LIVE });
    if (info?.already) return json(req, { already: true });
    if (!info || info.error) return json(req, { error: info?.error || 'This publication is not for sale.' }, 400);

    const price = Number(info.price_cents);
    const fee = Math.min(Math.round(price * (FEE + CARD_PERCENT) / 100 + CARD_FIXED), price - 1);
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: [{
        quantity: 1,
        price_data: { currency: info.currency, unit_amount: price, product_data: { name: String(info.title).slice(0, 250) } },
      }],
      payment_intent_data: {
        application_fee_amount: fee,
        transfer_data: { destination: info.account },
        metadata: { pub_id, buyer: user.id },
      },
      metadata: { pub_id, buyer: user.id, fee: String(fee) },
      client_reference_id: user.id,
      customer_email: user.email,
      success_url: `${site}#/doc/${pub_id}/paid`,
      cancel_url: `${site}#/doc/${pub_id}`,
    });
    return json(req, { url: session.url });
  } catch (err) {
    console.error(err);
    return json(req, { error: 'Could not start the payment. Try again.' }, 500);
  }
});
