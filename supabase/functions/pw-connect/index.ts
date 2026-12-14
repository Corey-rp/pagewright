// Pagewright: connect a publisher's Stripe account (Stripe Connect, Express) so they can sell.
// Deploy with "Verify JWT" ON. Secrets it needs (Edge Functions > Secrets):
//   STRIPE_SECRET_KEY    your Stripe secret key (sk_test_... while testing)
//   PW_FUNCTIONS_SECRET  the value from: select value from pagewright.app_secrets where name = 'functions';
//   PW_SITE_URLS         optional, comma separated site addresses, default below
// SUPABASE_URL and SUPABASE_ANON_KEY are provided by Supabase. The service role key is not used.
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
    return json(req, { error: 'Live payments are switched off. Set PW_LIVE=yes when you are ready.' }, 503);
  }
  try {
    const user = await currentUser(req);
    if (!user) return json(req, { error: 'Sign in first.' }, 401);
    const { action = 'status', site = '' } = await req.json().catch(() => ({}));
    const seller = await rpc('sales_get_seller', { uid: user.id, live: LIVE });

    if (action === 'status') {
      if (!seller) return json(req, { connected: false, test: !LIVE });
      const acct = await stripe.accounts.retrieve(seller.account);
      await rpc('sales_set_seller', { uid: user.id, acct: acct.id, charges: acct.charges_enabled, details: acct.details_submitted, live: LIVE });
      return json(req, { connected: true, charges_enabled: acct.charges_enabled, details_submitted: acct.details_submitted, test: !LIVE });
    }

    if (action === 'onboard') {
      if (!SITES.includes(site)) return json(req, { error: 'Unknown site address.' }, 400);
      let account = seller?.account as string | undefined;
      if (!account) {
        const acct = await stripe.accounts.create({
          type: 'express',
          email: user.email,
          capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
          metadata: { pagewright_owner: user.id },
        });
        await rpc('sales_set_seller', { uid: user.id, acct: acct.id, charges: acct.charges_enabled, details: acct.details_submitted, live: LIVE });
        // If two tabs raced, keep whichever account was stored first.
        account = (await rpc('sales_get_seller', { uid: user.id, live: LIVE }))?.account || acct.id;
      }
      const link = await stripe.accountLinks.create({
        account: account!,
        type: 'account_onboarding',
        refresh_url: `${site}#/dashboard/sales`,
        return_url: `${site}#/dashboard/sales`,
      });
      return json(req, { url: link.url });
    }

    if (action === 'dashboard') {
      if (!seller?.details_submitted) return json(req, { error: 'Finish connecting Stripe first.' }, 400);
      const link = await stripe.accounts.createLoginLink(seller.account);
      return json(req, { url: link.url });
    }

    return json(req, { error: 'Unknown action.' }, 400);
  } catch (err) {
    console.error(err);
    return json(req, { error: 'Something went wrong talking to Stripe. Try again.' }, 500);
  }
});
