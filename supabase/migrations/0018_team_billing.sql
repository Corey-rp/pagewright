-- Pagewright 0018: Team billing by card ($79 a month with 5 members, $15 a month for each extra
-- member, up to 25 members in total).
--
-- Run after 0013 and 0017, in the SQL Editor of the project that holds the "pagewright" schema.
-- Safe to run more than once. Changes nothing outside the pagewright schema. Run it BEFORE you
-- deploy the new pw-billing and pw-stripe-webhook. If you ever run 0013 or 0017 again, run this
-- file again afterwards: they contain the older versions of the functions redefined here.
--
-- How it fits together
--   * The Stripe webhook works out the plan and the seat count from the price actually charged
--     and calls billing_apply_subscription(). That is the only way profiles.plan and
--     teams.seat_limit change. Nobody can set either from the browser.
--   * subscriptions.seats holds the number of members the subscription pays for (null unless the
--     plan is team). teams.seat_limit follows it.
--   * seat_limit is exactly what the subscription pays for. A team that already has more people than
--     that keeps them (nobody is removed), but no new invitation or acceptance is possible until it is
--     back under the limit. billing_reserve_seats() lowers the limit BEFORE a seat decrease is sent to
--     Stripe, so invitations cannot refill seats the owner is being credited for.
--   * The owner account (handle corey_rp) keeps its hand-set plan, as in 0013.

-- ---------------------------------------------------------------------------
-- Seats on the subscription row
-- ---------------------------------------------------------------------------
alter table pagewright.subscriptions add column if not exists seats integer;
alter table pagewright.subscriptions drop constraint if exists subscriptions_seats_check;
alter table pagewright.subscriptions add constraint subscriptions_seats_check
  check (seats is null or seats between 1 and 25);
-- Owners may read their own row (still without the Stripe ids); nobody can write from the browser.
grant select (seats) on pagewright.subscriptions to authenticated;

-- ---------------------------------------------------------------------------
-- Is Team billing set up? Anyone may ask (the Pricing page does, signed out too).
-- ---------------------------------------------------------------------------
create or replace function pagewright.billing_team_ready()
returns boolean
language sql
immutable
set search_path = ''
as $$ select true; $$;
revoke all on function pagewright.billing_team_ready() from public;
grant execute on function pagewright.billing_team_ready() to anon, authenticated;

-- ---------------------------------------------------------------------------
-- billing_get: now with the seats
-- ---------------------------------------------------------------------------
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
  select stripe_customer_id, stripe_subscription_id, plan, status, seats into r
    from pagewright.subscriptions where owner = uid and livemode = live;
  if not found then return jsonb_build_object('customer', null, 'status', 'none', 'profile_plan', coalesce(pp, 'free')); end if;
  return jsonb_build_object('customer', r.stripe_customer_id, 'subscription', r.stripe_subscription_id,
                            'plan', r.plan, 'status', r.status, 'seats', r.seats,
                            'profile_plan', coalesce(pp, 'free'));
end;
$$;

-- What the seat change needs to know about the owner's team: members and pending invitations.
create or replace function pagewright.billing_team_usage(secret text, uid uuid, live boolean)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare t record; m integer; i integer;
begin
  if not pagewright.functions_secret_ok(secret) then raise exception 'Not allowed.' using errcode = '42501'; end if;
  if not pagewright.sales_mode_ok(live) then
    return jsonb_build_object('error', 'Payments are being set up. Try again later.');
  end if;
  select id, seat_limit into t from pagewright.teams where owner = uid;
  if not found then return jsonb_build_object('has_team', false, 'members', 0, 'invites', 0, 'used', 0); end if;
  select count(*) into m from pagewright.team_members tm where tm.team_id = t.id;
  select count(*) into i from pagewright.team_invites ti where ti.team_id = t.id and ti.expires_at > now();
  return jsonb_build_object('has_team', true, 'members', m, 'invites', i, 'used', m + i, 'seat_limit', t.seat_limit);
end;
$$;

-- Called by pw-billing BEFORE it changes the members in Stripe. Locks the team row, checks that the
-- members plus pending invitations fit in `want`, and on a decrease lowers seat_limit to `want`
-- right away (so no new invitation can fill the seats being credited). On an increase seat_limit is
-- left alone: it only rises when the webhook applies the paid subscription. Returns the previous
-- limit so the caller can put it back with billing_restore_seats() if Stripe refuses the change.
create or replace function pagewright.billing_reserve_seats(secret text, uid uuid, live boolean, want integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare t record; m integer; i integer;
begin
  if not pagewright.functions_secret_ok(secret) then raise exception 'Not allowed.' using errcode = '42501'; end if;
  if not pagewright.sales_mode_ok(live) then
    return jsonb_build_object('ok', false, 'error', 'Payments are being set up. Try again later.');
  end if;
  if want is null or want not between 1 and 25 then
    return jsonb_build_object('ok', false, 'error', 'Choose between 5 and 25 members.');
  end if;
  select id, seat_limit into t from pagewright.teams where owner = uid for update;
  if not found then return jsonb_build_object('ok', true, 'previous', null, 'members', 0, 'invites', 0); end if;
  select count(*) into m from pagewright.team_members tm where tm.team_id = t.id;
  select count(*) into i from pagewright.team_invites ti where ti.team_id = t.id and ti.expires_at > now();
  if want < m + i then
    return jsonb_build_object('ok', false, 'members', m, 'invites', i, 'used', m + i, 'previous', t.seat_limit);
  end if;
  if want < t.seat_limit then
    update pagewright.teams set seat_limit = want where id = t.id;
  end if;
  return jsonb_build_object('ok', true, 'members', m, 'invites', i, 'used', m + i, 'previous', t.seat_limit);
end;
$$;

-- Puts the limit back after Stripe refused a decrease (only ever raises it, never above 25).
create or replace function pagewright.billing_restore_seats(secret text, uid uuid, live boolean, prev integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not pagewright.functions_secret_ok(secret) then raise exception 'Not allowed.' using errcode = '42501'; end if;
  if not pagewright.sales_mode_ok(live) or prev is null then return; end if;
  -- Never above what is paid: another seat change may have gone through in the meantime.
  update pagewright.teams t
     set seat_limit = least(prev, 25, coalesce((select s.seats from pagewright.subscriptions s
                                                where s.owner = uid and s.livemode = live), 5))
   where t.owner = uid
     and t.seat_limit < least(prev, 25, coalesce((select s.seats from pagewright.subscriptions s
                                                  where s.owner = uid and s.livemode = live), 5));
end;
$$;

-- ---------------------------------------------------------------------------
-- billing_apply_subscription: the 0013 rules, plus seats
-- ---------------------------------------------------------------------------
drop function if exists pagewright.billing_apply_subscription(text, uuid, text, text, text, text, text, timestamptz, boolean, boolean, boolean);
drop function if exists pagewright.billing_apply_subscription(text, uuid, text, text, text, text, text, timestamptz, boolean, boolean, boolean, integer);

-- new_seats is the number of members the subscription pays for (the webhook works it out from
-- the price items; null for plans other than team). For a team plan that is on, teams.seat_limit
-- is exactly that. A team with more people than that keeps them (a notice is logged), but takes
-- nobody new until it is back under the limit.
create or replace function pagewright.billing_apply_subscription(secret text, uid uuid, customer text, sub_id text,
    new_plan text, new_interval text, new_status text, period_end timestamptz, cancel_at_end boolean, live boolean,
    force boolean default false, new_seats integer default null)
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
  seat_n integer;
  used integer;
  tid uuid;
begin
  if not pagewright.functions_secret_ok(secret) then raise exception 'Not allowed.' using errcode = '42501'; end if;
  -- Events of the other Stripe mode are ignored (the site only honours its own mode).
  if not pagewright.sales_mode_ok(live) then return; end if;
  if customer !~ '^cus_[A-Za-z0-9]+$' or sub_id !~ '^sub_[A-Za-z0-9]+$' then
    raise exception 'Bad Stripe id.' using errcode = '22023';
  end if;
  if new_plan is not null and new_plan not in ('starter', 'pro', 'team') then new_plan := null; end if;
  if new_interval is not null and new_interval not in ('month', 'year') then new_interval := null; end if;
  -- Only a team has seats: 5 when the caller sends none, never outside 1 to 25.
  seat_n := case when new_plan = 'team' then least(greatest(coalesce(new_seats, 5), 1), 25) end;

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
         seats = case when new_plan = 'team' then seat_n when new_plan is not null then null else seats end,
         status = new_status,
         current_period_end = period_end,
         cancel_at_period_end = coalesce(cancel_at_end, false),
         updated_at = now()
   where owner = who and livemode = live;

  if who = keep then return; end if;
  if on_now then
    update pagewright.profiles set plan = new_plan where id = who and plan is distinct from new_plan;
    if new_plan = 'team' then
      select t.id into tid from pagewright.teams t where t.owner = who;
      if tid is not null then
        select (select count(*) from pagewright.team_members m where m.team_id = tid)
             + (select count(*) from pagewright.team_invites i where i.team_id = tid and i.expires_at > now())
          into used;
        if seat_n < used then
          raise notice 'Team % pays for % seats but has % members and invitations: nobody new can join until it is under the limit.', tid, seat_n, used;
        end if;
        update pagewright.teams set seat_limit = seat_n where id = tid;
      end if;
    end if;
  elsif ended then
    update pagewright.profiles set plan = 'free' where id = who and plan <> 'free';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- billing_status: now with the seats the plan pays for and the seats in use
-- ---------------------------------------------------------------------------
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
  tid uuid;
  used integer;
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  select plan into p from pagewright.profiles where id = me;
  select plan, billing_interval, status, current_period_end, cancel_at_period_end, stripe_subscription_id, seats into r
    from pagewright.subscriptions where owner = me and livemode = pagewright.sales_live();
  select t.id into tid from pagewright.teams t where t.owner = me;
  if tid is not null then
    select (select count(*) from pagewright.team_members m where m.team_id = tid)
         + (select count(*) from pagewright.team_invites i where i.team_id = tid and i.expires_at > now())
      into used;
  end if;
  return jsonb_build_object(
    'plan', coalesce(p, 'free'),
    'sub_plan', r.plan,
    'interval', r.billing_interval,
    'status', coalesce(r.status, 'none'),
    'current_period_end', r.current_period_end,
    'cancel_at_period_end', coalesce(r.cancel_at_period_end, false),
    'has_subscription', r.stripe_subscription_id is not null,
    'seats', r.seats,
    'seats_used', used
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- create_team: the 0017 rules, and a new team starts with the seats the subscription pays for
-- ---------------------------------------------------------------------------
create or replace function pagewright.create_team(p_handle text, p_name text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  h text := lower(trim(coalesce(p_handle, '')));
  n text := trim(coalesce(p_name, ''));
  tid uuid;
  paid_seats integer;
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if not exists (select 1 from pagewright.profiles pr where pr.id = me and pr.plan = 'team') then
    raise exception 'Teams come with the Team plan.' using errcode = 'P0001', hint = 'pagewright_team_plan';
  end if;
  if exists (select 1 from pagewright.teams t where t.owner = me) then
    raise exception 'You already have a team.' using errcode = 'P0001', hint = 'pagewright_team';
  end if;
  if h !~ '^[a-z0-9_]{3,30}$' then
    raise exception 'The team address needs 3 to 30 letters, numbers or underscores.' using errcode = 'P0001', hint = 'pagewright_team';
  end if;
  if char_length(n) not between 1 and 80 then
    raise exception 'Give the team a name of up to 80 characters.' using errcode = 'P0001', hint = 'pagewright_team';
  end if;
  if exists (select 1 from pagewright.teams t where t.handle = h)
     or exists (select 1 from pagewright.profiles pr where pr.handle = h and pr.id <> me) then
    raise exception 'That team address is taken.' using errcode = 'P0001', hint = 'pagewright_team';
  end if;
  -- A running team subscription says how many members it pays for; a hand-set plan gets the default 5.
  select s.seats into paid_seats from pagewright.subscriptions s
   where s.owner = me and s.livemode = pagewright.sales_live() and s.plan = 'team'
     and s.status in ('active', 'trialing', 'past_due') and s.seats is not null;
  insert into pagewright.teams (owner, handle, name, seat_limit)
  values (me, h, n, least(greatest(coalesce(paid_seats, 5), 1), 25)) returning id into tid;
  insert into pagewright.team_members (team_id, user_id, role) values (tid, me, 'owner');
  return jsonb_build_object('team_id', tid, 'handle', h, 'name', n);
end;
$$;

do $$
declare f text;
begin
  -- Called by the Edge Functions with the publishable key; each checks the secret first.
  foreach f in array array[
    'pagewright.billing_get(text, uuid, boolean)',
    'pagewright.billing_team_usage(text, uuid, boolean)',
    'pagewright.billing_reserve_seats(text, uuid, boolean, integer)',
    'pagewright.billing_restore_seats(text, uuid, boolean, integer)',
    'pagewright.billing_apply_subscription(text, uuid, text, text, text, text, text, timestamptz, boolean, boolean, boolean, integer)'
  ] loop
    execute format('revoke all on function %s from public', f);
    execute format('grant execute on function %s to anon, authenticated', f);
  end loop;
end $$;

revoke all on function pagewright.billing_status() from public, anon;
grant execute on function pagewright.billing_status() to authenticated;

notify pgrst, 'reload schema';
