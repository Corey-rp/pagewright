// Pagewright: plan billing. Starts a Stripe Checkout for a Starter or Pro subscription, or opens
// the Stripe billing portal (change card, see invoices, cancel). The user must be signed in.
// Deploy with "Verify JWT" ON. Secrets: STRIPE_SECRET_KEY, PW_FUNCTIONS_SECRET, optional
// PW_SITE_URLS. Prices come from the table below, never from the browser, and use inline
// price_data, so no products or prices need to exist in the Stripe dashboard.
// Which plan an account is on is only ever set by the Stripe webhook (pw-stripe-webhook).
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
const LIVE = /^(sk|rk)_live_/.test(KEY);
// Created only when a key is set, so a missing secret gives a clear error instead of a crash.
const stripe = KEY ? new Stripe(KEY, { httpClient: Stripe.createFetchHttpClient() }) : (null as unknown as Stripe);

// Cents, in US dollars. Keep in step with the Pricing page (js/views.js, PLANS): yearly is
// twelve months less 10%. Team is sold by hand ("Contact us"), so it is not here.
const PRICES: Record<string, { name: string; month: number; year: number }> = {
  starter: { name: 'Starter', month: 900, year: 9720 },
  pro: { name: 'Pro', month: 2000, year: 21600 },
};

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
  if (!KEY || !SECRET) return json(req, { error: 'Billing is not set up yet.' }, 503);
  if (LIVE && Deno.env.get('PW_LIVE') !== 'yes') {
    return json(req, { error: 'Live payments are switched off.' }, 503);
  }
  try {
    const user = await currentUser(req);
    if (!user) return json(req, { error: 'Sign in first.' }, 401);
    const { action = '', plan = '', interval = '', site = '' } = await req.json().catch(() => ({}));
    if (!SITES.includes(site)) return json(req, { error: 'Unknown site address.' }, 400);

    const state = await rpc('billing_get', { uid: user.id, live: LIVE });
    if (state?.error) return json(req, { error: state.error }, 400);
    let customer: string | null = state?.customer || null;
    const running = ['active', 'trialing', 'past_due'].includes(state?.status);
    // Team is arranged by hand and managed in Stripe's own way, not through this checkout.
    if (action === 'checkout' && state?.profile_plan === 'team') {
      return json(req, { error: 'Your account is on Team. Email reupd.business@gmail.com to change it.' }, 409);
    }

    if (action === 'portal') {
      if (!customer) return json(req, { error: 'There is no billing to manage yet.' }, 400);
      const portal = await stripe.billingPortal.sessions.create({ customer, return_url: `${site}#/dashboard/plan` });
      return json(req, { url: portal.url });
    }

    if (action !== 'checkout') return json(req, { error: 'Unknown action.' }, 400);
    const row = Object.hasOwn(PRICES, plan) ? PRICES[plan] : null;
    if (!row) return json(req, { error: 'That plan is not for sale here.' }, 400);
    if (interval !== 'month' && interval !== 'year') return json(req, { error: 'Choose monthly or yearly billing.' }, 400);
    // Already on this plan: card changes and cancellation go through the billing portal. Moving to
    // the other plan is allowed; the webhook ends the old subscription once the new one is paid
    // (and credits the unused time to the customer's balance).
    if (running && state.plan === plan) {
      return json(req, { error: 'You already have this plan. Use Manage billing to change or cancel it.' }, 409);
    }

    if (!customer) {
      const created = await stripe.customers.create({ email: user.email, metadata: { owner: user.id } });
      await rpc('billing_record_customer', { uid: user.id, customer: created.id, live: LIVE });
      // If two requests raced, the first customer recorded wins.
      customer = (await rpc('billing_get', { uid: user.id, live: LIVE }))?.customer || created.id;
    }
    const meta = { owner: user.id, plan, interval };
    // Only one checkout at a time: close any the buyer left open, so two cannot both be paid.
    const open = await stripe.checkout.sessions.list({ customer: customer!, status: 'open', limit: 20 });
    for (const o of open.data) {
      if (o.mode === 'subscription') await stripe.checkout.sessions.expire(o.id).catch((e) => console.error(e));
    }
    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      // Cards only: a delayed method (bank debit) would leave a plan switch half done.
      payment_method_types: ['card'],
      customer,
      line_items: [{
        quantity: 1,
        price_data: {
          currency: 'usd',
          unit_amount: row[interval as 'month' | 'year'],
          recurring: { interval: interval as 'month' | 'year' },
          product_data: { name: `Pagewright ${row.name}` },
        },
      }],
      subscription_data: { metadata: meta },
      metadata: meta,
      client_reference_id: user.id,
      success_url: `${site}#/dashboard/plan/paid`,
      cancel_url: `${site}#/dashboard/plan`,
    });
    return json(req, { url: session.url });
  } catch (err) {
    console.error(err);
    return json(req, { error: 'Could not reach billing. Try again.' }, 500);
  }
});
