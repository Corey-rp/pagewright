// Pagewright: plan billing. Starts a Stripe Checkout for a Starter, Pro or Team subscription,
// changes the members a Team pays for, or opens the Stripe billing portal (change card, see
// invoices, cancel). The user must be signed in.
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

// Cents, in US dollars. Keep in step with the Pricing page (js/views.js, PLANS) and with
// PLAN_PRICES in pw-stripe-webhook/index.ts: yearly is twelve months less 10%.
const PRICES: Record<string, { name: string; month: number; year: number }> = {
  starter: { name: 'Starter', month: 900, year: 9720 },
  pro: { name: 'Pro', month: 2000, year: 21600 },
};
// Team: the base price includes 5 members, each extra member costs more, 25 members at most.
// Monthly $79 + $15 each; yearly $853.20 + $162 each (twelve months less 10%).
const TEAM = {
  included: 5, max: 25,
  base: { month: 7900, year: 85320 },
  extra: { month: 1500, year: 16200 },
};
const memberCount = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= TEAM.included && v <= TEAM.max ? v : null);
// The Team items of a subscription, read by what they cost (currency, interval and interval_count as in the webhook).
const isPrice = (i: Stripe.SubscriptionItem, cents: number, every: 'month' | 'year') =>
  i.price.currency === 'usd' && i.price.recurring?.interval === every && i.price.recurring?.interval_count === 1 && i.price.unit_amount === cents;
function teamItems(sub: Stripe.Subscription) {
  for (const every of ['month', 'year'] as const) {
    const base = sub.items.data.find((i) => isPrice(i, TEAM.base[every], every));
    if (!base) continue;
    const extra = sub.items.data.filter((i) => i.id !== base.id && isPrice(i, TEAM.extra[every], every));
    return { every, base, extra, have: extra.reduce((n, e) => n + (e.quantity || 0), 0) };
  }
  return null;
}
const idOf = (x: unknown) => (typeof x === 'string' ? x : (x as { id?: string } | null)?.id || '');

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
    const { action = '', plan = '', interval = '', site = '', members = null } = await req.json().catch(() => ({}));
    if (!SITES.includes(site)) return json(req, { error: 'Unknown site address.' }, 400);

    const state = await rpc('billing_get', { uid: user.id, live: LIVE });
    if (state?.error) return json(req, { error: state.error }, 400);
    let customer: string | null = state?.customer || null;
    const running = ['active', 'trialing', 'past_due'].includes(state?.status);
    const onTeamSub = running && state?.plan === 'team';
    // A Team plan set by hand (no Stripe subscription) is changed by email. Paying Team
    // subscribers switch plans like anyone else.
    if (action === 'checkout' && state?.profile_plan === 'team' && !onTeamSub) {
      return json(req, { error: 'Your account is on Team. Email reupd.business@gmail.com to change it.' }, 409);
    }

    if (action === 'portal') {
      if (!customer) return json(req, { error: 'There is no billing to manage yet.' }, 400);
      const portal = await stripe.billingPortal.sessions.create({ customer, return_url: `${site}#/dashboard/plan` });
      return json(req, { url: portal.url });
    }

    if (action === 'seats') {
      const want = memberCount(members);
      if (want === null) return json(req, { error: `Choose between ${TEAM.included} and ${TEAM.max} members.` }, 400);
      if (!onTeamSub || !state.subscription) return json(req, { error: 'Members can be changed on a paid Team plan.' }, 400);
      const sub = await stripe.subscriptions.retrieve(state.subscription);
      if (idOf(sub.customer) !== customer || !['active', 'trialing'].includes(sub.status)) {
        return json(req, { error: 'Your Team plan is not active. Use Manage billing to fix the payment first.' }, 409);
      }
      const seen = teamItems(sub);
      if (!seen) return json(req, { error: 'This subscription is not a Team plan.' }, 400);
      const every = seen.every;
      const extras = want - TEAM.included;
      const total = TEAM.base[every] + TEAM.extra[every] * extras;
      if (seen.have === extras && seen.extra.length <= 1) return json(req, { seats: want, total_cents: total, interval: every, unchanged: true });

      // Before Stripe: check the team fits in `want` and, for fewer members, lower the limit now, so
      // invitations cannot refill seats that are about to be credited. An increase waits for the webhook.
      const hold = await rpc('billing_reserve_seats', { uid: user.id, live: LIVE, want });
      if (hold?.error) return json(req, { error: hold.error }, 400);
      if (!hold?.ok) {
        return json(req, { error: `Your team has ${hold.members} members and ${hold.invites} pending invitations. Remove people or cancel invitations first.` }, 409);
      }
      try {
        // Read the subscription again just before the change, so two quick changes cannot both add an extra item.
        const now = teamItems(await stripe.subscriptions.retrieve(sub.id));
        if (!now) throw new Error('Not a Team subscription any more.');
        const extra = now.extra[0];
        const items = extra
          ? [extras > 0 ? { id: extra.id, quantity: extras } : { id: extra.id, deleted: true }]
          // An item added to a running subscription needs an existing product; the Team product is reused.
          : [{ quantity: extras, price_data: { currency: 'usd', product: idOf(now.base.price.product), unit_amount: TEAM.extra[every], recurring: { interval: every } } }];
        // always_invoice: extra members are charged for the rest of this period right away, and
        // removed members are credited at once, so nobody gets seats for free until the next
        // renewal. error_if_incomplete: if the card is declined nothing changes. The idempotency key
        // makes a repeated or simultaneous identical request one change.
        const updated = await stripe.subscriptions.update(sub.id, { items, proration_behavior: 'always_invoice', payment_behavior: 'error_if_incomplete' },
          { idempotencyKey: `seats:${sub.id}:${extra?.id ?? 'none'}:${want}` });
        // Two different requests at once could still have added two extra items: keep one, with the right quantity.
        const after = teamItems(updated);
        if (after && after.extra.length > 1) {
          await stripe.subscriptions.update(sub.id, {
            items: after.extra.map((e, n) => (n === 0 ? { id: e.id, quantity: extras } : { id: e.id, deleted: true })),
            proration_behavior: 'always_invoice',  // credit the duplicate's charge back
          });
        }
      } catch (err) {
        console.error(err);
        if (hold.previous) await rpc('billing_restore_seats', { uid: user.id, live: LIVE, prev: hold.previous }).catch((e) => console.error(e));
        return json(req, { error: 'The change could not be paid. Update your card under Manage billing and try again.' }, 402);
      }
      // The webhook applies the new seats to the database; the Plan page waits for it.
      return json(req, { seats: want, total_cents: total, interval: every });
    }

    if (action !== 'checkout') return json(req, { error: 'Unknown action.' }, 400);
    const isTeam = plan === 'team';
    const row = Object.hasOwn(PRICES, plan) ? PRICES[plan] : null;
    if (!row && !isTeam) return json(req, { error: 'That plan is not for sale here.' }, 400);
    if (interval !== 'month' && interval !== 'year') return json(req, { error: 'Choose monthly or yearly billing.' }, 400);
    const seats = isTeam ? memberCount(members) : null;
    if (isTeam && seats === null) return json(req, { error: `Choose between ${TEAM.included} and ${TEAM.max} members.` }, 400);
    // Already on this plan: card changes and cancellation go through the billing portal. Moving to
    // the other plan is allowed; the webhook ends the old subscription once the new one is paid
    // (and credits the unused time to the customer's balance).
    if (running && state.plan === plan) {
      return json(req, { error: isTeam ? 'You already have the Team plan. Use Change members, or Manage billing to cancel.' : 'You already have this plan. Use Manage billing to change or cancel it.' }, 409);
    }

    if (!customer) {
      const created = await stripe.customers.create({ email: user.email, metadata: { owner: user.id } });
      await rpc('billing_record_customer', { uid: user.id, customer: created.id, live: LIVE });
      // If two requests raced, the first customer recorded wins.
      customer = (await rpc('billing_get', { uid: user.id, live: LIVE }))?.customer || created.id;
    }
    const meta: Record<string, string> = { owner: user.id, plan, interval };
    if (seats !== null) meta.members = String(seats);
    const every = interval as 'month' | 'year';
    const lineItems = isTeam
      ? [
        { quantity: 1, price_data: { currency: 'usd', unit_amount: TEAM.base[every], recurring: { interval: every }, product_data: { name: 'Pagewright Team' } } },
        // Checkout does not take a quantity of 0, so the extra-member item is left out for 5 members.
        ...(seats! > TEAM.included ? [{ quantity: seats! - TEAM.included, price_data: { currency: 'usd', unit_amount: TEAM.extra[every], recurring: { interval: every }, product_data: { name: 'Pagewright Team: extra member' } } }] : []),
      ]
      : [{ quantity: 1, price_data: { currency: 'usd', unit_amount: row![every], recurring: { interval: every }, product_data: { name: `Pagewright ${row!.name}` } } }];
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
      line_items: lineItems,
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
