-- Pagewright 0013: paid plans (Starter and Pro subscriptions) with Stripe Billing.
-- Run once in the Supabase SQL Editor of the Pagewright project, after 0012. Safe to run again.
-- Changes nothing outside the pagewright schema.
--
-- How it fits together:
--   * The Edge Function pw-billing starts a Stripe Checkout (mode subscription) or a billing
--     portal session for the signed-in user. The Stripe webhook (pw-stripe-webhook) tells the
--     database what happened, through the functions below.
--   * profiles.plan is only ever changed by billing_apply_subscription(), which refuses to run
--     without the random value in pagewright.app_secrets ('functions', see 0011). Clients have no
--     grant on profiles.plan and no way to call that function successfully, so nobody can set
--     their own plan.
--   * Team is sold by hand ("Contact us"); it is never set by this file, but it is left alone
--     until the account's own subscription ends.

-- ---------------------------------------------------------------------------
-- One row per account and Stripe mode: the Stripe customer and its current subscription
-- ---------------------------------------------------------------------------
create table if not exists pagewright.subscriptions (
  owner                  uuid not null references pagewright.profiles (id) on delete cascade,
  livemode               boolean not null default false,
  stripe_customer_id     text not null,
  stripe_subscription_id text unique,
  plan                   text check (plan in ('starter', 'pro', 'team')),
  billing_interval       text check (billing_interval in ('month', 'year')),
  status                 text not null default 'none',
  current_period_end     timestamptz,
  cancel_at_period_end   boolean not null default false,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  primary key (owner, livemode)
);
create unique index if not exists subscriptions_customer_idx
  on pagewright.subscriptions (stripe_customer_id, livemode);

alter table pagewright.subscriptions enable row level security;
revoke all on pagewright.subscriptions from public, anon, authenticated;
-- Owners may read their own row, without the Stripe ids. Nobody can write from the browser.
grant select (owner, livemode, plan, billing_interval, status, current_period_end, cancel_at_period_end, created_at, updated_at)
  on pagewright.subscriptions to authenticated;

drop policy if exists "Owners read their subscription" on pagewright.subscriptions;
create policy "Owners read their subscription"
  on pagewright.subscriptions for select to authenticated
  using (owner = (select auth.uid()) and livemode = (select pagewright.sales_live()));

-- ---------------------------------------------------------------------------
-- Functions the Edge Functions call (each checks the secret first)
-- ---------------------------------------------------------------------------
drop function if exists pagewright.billing_get(text, uuid, boolean);
drop function if exists pagewright.billing_record_customer(text, uuid, text, boolean);
drop function if exists pagewright.billing_apply_subscription(text, uuid, text, text, text, text, text, timestamptz, boolean, boolean);
drop function if exists pagewright.billing_apply_subscription(text, uuid, text, text, text, text, text, timestamptz, boolean, boolean, boolean);

-- What checkout and the portal need: the account's Stripe customer and subscription state.
create or replace function pagewright.billing_get(secret text, uid uuid, live boolean)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare r record; pp text;
begin
  if not pagewright.functions_secret_ok(secret) then raise exception 'Not allowed.' using errcode = '42501'; end if;
  if not pagewright.sales_mode_ok(live) then
    return jsonb_build_object('error', 'Payments are being set up. Try again later.');
  end if;
  select pr.plan into pp from pagewright.profiles pr where pr.id = uid;
  select stripe_customer_id, stripe_subscription_id, plan, status into r
    from pagewright.subscriptions where owner = uid and livemode = live;
  if not found then return jsonb_build_object('customer', null, 'status', 'none', 'profile_plan', coalesce(pp, 'free')); end if;
  return jsonb_build_object('customer', r.stripe_customer_id, 'subscription', r.stripe_subscription_id,
                            'plan', r.plan, 'status', r.status, 'profile_plan', coalesce(pp, 'free'));
end;
$$;

-- Remembers which Stripe customer belongs to which account. A customer id never changes once set.
create or replace function pagewright.billing_record_customer(secret text, uid uuid, customer text, live boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not pagewright.functions_secret_ok(secret) then raise exception 'Not allowed.' using errcode = '42501'; end if;
  -- Another Stripe mode is skipped quietly (not an error, so Stripe is not told to retry).
  if not pagewright.sales_mode_ok(live) then return; end if;
  if customer !~ '^cus_[A-Za-z0-9]+$' then raise exception 'Bad customer id.' using errcode = '22023'; end if;
  insert into pagewright.subscriptions (owner, livemode, stripe_customer_id)
  values (uid, live, customer)
  on conflict (owner, livemode) do nothing;
end;
$$;

-- Applies what Stripe says about a subscription and sets profiles.plan from it.
--   active, trialing        the plan is on
--   past_due, incomplete    nothing changes yet (Stripe is still retrying the card)
--   canceled, unpaid,
--   incomplete_expired      back to free
-- The account is found by its Stripe customer; uid (from the subscription's metadata) is only
-- used when the customer was not recorded yet. Events can arrive out of order, so:
--   * a canceled (or expired) subscription never comes back to life;
--   * an event about a different subscription never replaces a running one, unless force is set
--     (only the paid checkout of a new plan sets it; the webhook then ends the old subscription).
-- The plan comes from what was charged (the webhook works it out from the price), not from metadata.
create or replace function pagewright.billing_apply_subscription(secret text, uid uuid, customer text, sub_id text,
    new_plan text, new_interval text, new_status text, period_end timestamptz, cancel_at_end boolean, live boolean, force boolean default false)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  who uuid;
  cur record;
  on_now boolean := new_status in ('active', 'trialing');
  ended boolean := new_status in ('canceled', 'unpaid', 'incomplete_expired');
  -- The project owner stays on Pro whatever happens here (as 0006 sets).
  keep uuid := '37e65ac4-2457-4846-8371-1ea898b389af';
begin
  if not pagewright.functions_secret_ok(secret) then raise exception 'Not allowed.' using errcode = '42501'; end if;
  -- Events of the other Stripe mode are ignored (the site only honours its own mode).
  if not pagewright.sales_mode_ok(live) then return; end if;
  if customer !~ '^cus_[A-Za-z0-9]+$' or sub_id !~ '^sub_[A-Za-z0-9]+$' then
    raise exception 'Bad Stripe id.' using errcode = '22023';
  end if;
  if new_plan is not null and new_plan not in ('starter', 'pro', 'team') then new_plan := null; end if;
  if new_interval is not null and new_interval not in ('month', 'year') then new_interval := null; end if;

  select owner into who from pagewright.subscriptions where stripe_customer_id = customer and livemode = live;
  if who is null then
    if uid is null or not exists (select 1 from pagewright.profiles where id = uid) then return; end if;
    -- The owner already has another Stripe customer: this one is not ours to adopt.
    if exists (select 1 from pagewright.subscriptions where owner = uid and livemode = live) then return; end if;
    who := uid;
    insert into pagewright.subscriptions (owner, livemode, stripe_customer_id)
    values (who, live, customer)
    on conflict (owner, livemode) do nothing;
  end if;

  select stripe_subscription_id, status into cur from pagewright.subscriptions where owner = who and livemode = live;
  -- A canceled subscription stays canceled, whatever late event says otherwise.
  if cur.stripe_subscription_id = sub_id and cur.status in ('canceled', 'incomplete_expired') then return; end if;
  -- A different subscription never replaces a running one (only a paid new-plan checkout may).
  if cur.stripe_subscription_id is not null and cur.stripe_subscription_id <> sub_id
     and cur.status in ('active', 'trialing', 'past_due') and not (coalesce(force, false) and on_now) then
    return;
  end if;
  -- A plan needs a plan name: an unknown price never switches anything on.
  if on_now and new_plan is null then return; end if;

  update pagewright.subscriptions
     set stripe_subscription_id = sub_id,
         plan = coalesce(new_plan, plan),
         billing_interval = coalesce(new_interval, billing_interval),
         status = new_status,
         current_period_end = period_end,
         cancel_at_period_end = coalesce(cancel_at_end, false),
         updated_at = now()
   where owner = who and livemode = live;

  if who = keep then return; end if;
  if on_now then
    update pagewright.profiles set plan = new_plan where id = who and plan is distinct from new_plan;
  elsif ended then
    update pagewright.profiles set plan = 'free' where id = who and plan <> 'free';
  end if;
end;
$$;

-- What the Plan page shows: the signed-in account's own billing state. Read-only.
create or replace function pagewright.billing_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  p text;
  r record;
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  select plan into p from pagewright.profiles where id = me;
  select plan, billing_interval, status, current_period_end, cancel_at_period_end, stripe_subscription_id into r
    from pagewright.subscriptions where owner = me and livemode = pagewright.sales_live();
  return jsonb_build_object(
    'plan', coalesce(p, 'free'),
    'sub_plan', r.plan,
    'interval', r.billing_interval,
    'status', coalesce(r.status, 'none'),
    'current_period_end', r.current_period_end,
    'cancel_at_period_end', coalesce(r.cancel_at_period_end, false),
    'has_subscription', r.stripe_subscription_id is not null
  );
end;
$$;

do $$
declare f text;
begin
  -- Called by the Edge Functions with the publishable key; each checks the secret first.
  foreach f in array array[
    'pagewright.billing_get(text, uuid, boolean)',
    'pagewright.billing_record_customer(text, uuid, text, boolean)',
    'pagewright.billing_apply_subscription(text, uuid, text, text, text, text, text, timestamptz, boolean, boolean, boolean)'
  ] loop
    execute format('revoke all on function %s from public', f);
    execute format('grant execute on function %s to anon, authenticated', f);
  end loop;
end $$;

revoke all on function pagewright.billing_status() from public, anon;
grant execute on function pagewright.billing_status() to authenticated;

notify pgrst, 'reload schema';
