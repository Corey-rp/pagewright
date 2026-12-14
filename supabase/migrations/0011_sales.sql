-- Pagewright 0011: selling publications (digital sales) with Stripe.
-- Run once in the Supabase SQL Editor of the Pagewright project, after 0010. Safe to run again.
-- Changes nothing outside the pagewright schema, apart from one more storage policy on the
-- locked bucket "pagewright-private" (it checks bucket_id, so no other bucket is touched).
--
-- How it fits together:
--   * A publisher connects a Stripe account (Stripe Connect, Express). Payouts go straight to
--     them; Pagewright keeps a 5% application fee, set in the Edge Functions.
--   * A book for sale has a price. Its files live in the locked bucket, like a private book.
--     Anyone can open its cover and its first preview pages; buyers and the owner open all of it.
--   * Three Edge Functions talk to Stripe (supabase/functions). They never use the service role
--     key: they call the functions below, which only work with the random value stored in
--     pagewright.app_secrets. That value is copied once into the functions' settings.

-- ---------------------------------------------------------------------------
-- Prices on publications
-- ---------------------------------------------------------------------------
alter table pagewright.publications
  add column if not exists price_cents   integer,
  add column if not exists currency      text not null default 'usd',
  add column if not exists preview_pages integer not null default 3;

alter table pagewright.publications drop constraint if exists publications_price_check;
alter table pagewright.publications add constraint publications_price_check
  check (price_cents is null or price_cents between 100 and 50000);
alter table pagewright.publications drop constraint if exists publications_currency_check;
alter table pagewright.publications add constraint publications_currency_check
  check (currency in ('usd', 'eur', 'gbp', 'cad', 'aud'));
alter table pagewright.publications drop constraint if exists publications_preview_check;
alter table pagewright.publications add constraint publications_preview_check
  check (preview_pages between 0 and 50);

grant update (price_cents, currency, preview_pages) on pagewright.publications to authenticated;

-- ---------------------------------------------------------------------------
-- Seller accounts: one Stripe connected account per publisher
-- ---------------------------------------------------------------------------
-- Test-mode and live-mode accounts are kept apart: going live never reuses a test account.
create table if not exists pagewright.seller_accounts (
  owner             uuid not null references pagewright.profiles (id) on delete cascade,
  livemode          boolean not null default false,
  stripe_account_id text not null unique,
  charges_enabled   boolean not null default false,
  details_submitted boolean not null default false,
  updated_at        timestamptz not null default now(),
  primary key (owner, livemode)
);
alter table pagewright.seller_accounts enable row level security;
revoke all on pagewright.seller_accounts from public, anon, authenticated;
-- The account id stays server-side; publishers only see whether they can sell.
grant select (owner, livemode, charges_enabled, details_submitted, updated_at) on pagewright.seller_accounts to authenticated;

-- ---------------------------------------------------------------------------
-- Purchases, written only by the Stripe webhook function
-- ---------------------------------------------------------------------------
create table if not exists pagewright.purchases (
  id                    uuid primary key default gen_random_uuid(),
  -- restrict: a publication that people bought cannot be deleted out from under them.
  publication_id        uuid not null references pagewright.publications (id) on delete restrict,
  buyer                 uuid not null references pagewright.profiles (id) on delete cascade,
  livemode              boolean not null default false,
  amount_cents          integer not null check (amount_cents > 0),
  currency              text not null,
  fee_cents             integer not null default 0 check (fee_cents >= 0),
  stripe_session_id     text not null unique,
  stripe_payment_intent text,
  status                text not null default 'paid' check (status in ('paid', 'refunded')),
  created_at            timestamptz not null default now()
);
create index if not exists purchases_buyer_idx on pagewright.purchases (buyer);
create index if not exists purchases_pub_idx on pagewright.purchases (publication_id);
create index if not exists purchases_pi_idx on pagewright.purchases (stripe_payment_intent);
alter table pagewright.purchases enable row level security;
revoke all on pagewright.purchases from public, anon, authenticated;
grant select (id, publication_id, buyer, livemode, amount_cents, currency, fee_cents, status, created_at)
  on pagewright.purchases to authenticated;

-- ---------------------------------------------------------------------------
-- The value the Edge Functions prove themselves with. Nobody can read it through the API.
-- Read it once in the SQL Editor:  select value from pagewright.app_secrets where name = 'functions';
-- ---------------------------------------------------------------------------
create table if not exists pagewright.app_secrets (
  name  text primary key,
  value text not null
);
alter table pagewright.app_secrets enable row level security;
revoke all on pagewright.app_secrets from public, anon, authenticated;
insert into pagewright.app_secrets (name, value)
values ('functions', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
on conflict (name) do nothing;

create or replace function pagewright.functions_secret_ok(s text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(length(s) >= 32, false)
     and exists (select 1 from pagewright.app_secrets a where a.name = 'functions' and a.value = s);
$$;
revoke all on function pagewright.functions_secret_ok(text) from public, anon, authenticated;

-- Whether the site takes real payments. Off (test mode) until you go live:
--   insert into pagewright.app_secrets (name, value) values ('live', 'yes')
--   on conflict (name) do update set value = 'yes';
-- Purchases and seller accounts of the other mode are then ignored everywhere.
create or replace function pagewright.sales_live()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from pagewright.app_secrets a where a.name = 'live' and a.value = 'yes');
$$;
revoke all on function pagewright.sales_live() from public;
grant execute on function pagewright.sales_live() to anon, authenticated;

drop policy if exists "Sellers read their own account" on pagewright.seller_accounts;
create policy "Sellers read their own account"
  on pagewright.seller_accounts for select to authenticated
  using (owner = (select auth.uid()) and livemode = (select pagewright.sales_live()));

drop policy if exists "Buyers and sellers read purchases" on pagewright.purchases;
create policy "Buyers and sellers read purchases"
  on pagewright.purchases for select to authenticated
  using (
    livemode = (select pagewright.sales_live())
    and (buyer = (select auth.uid())
         or exists (select 1 from pagewright.publications p
                    where p.id = purchases.publication_id and p.owner = (select auth.uid())))
  );

-- ---------------------------------------------------------------------------
-- Functions the Edge Functions call (each checks the secret first)
-- ---------------------------------------------------------------------------
drop function if exists pagewright.sales_get_seller(text, uuid);
drop function if exists pagewright.sales_set_seller(text, uuid, text, boolean, boolean);
drop function if exists pagewright.sales_checkout_info(text, uuid, uuid);
drop function if exists pagewright.sales_record_purchase(text, text, uuid, uuid, integer, text, integer, text);

-- Every function below refuses to work when the Stripe key's mode (live) differs from the
-- site's mode (sales_live), so a test key can never unlock live books or the other way round.
create or replace function pagewright.sales_mode_ok(live boolean)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$ select coalesce(live, false) = pagewright.sales_live(); $$;
revoke all on function pagewright.sales_mode_ok(boolean) from public, anon, authenticated;

create or replace function pagewright.sales_get_seller(secret text, uid uuid, live boolean)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare r record;
begin
  if not pagewright.functions_secret_ok(secret) then raise exception 'Not allowed.' using errcode = '42501'; end if;
  if not pagewright.sales_mode_ok(live) then raise exception 'Stripe key and site mode differ.' using errcode = '22023'; end if;
  select stripe_account_id, charges_enabled, details_submitted into r
    from pagewright.seller_accounts where owner = uid and livemode = live;
  if not found then return null; end if;
  return jsonb_build_object('account', r.stripe_account_id, 'charges_enabled', r.charges_enabled,
                            'details_submitted', r.details_submitted);
end;
$$;

create or replace function pagewright.sales_set_seller(secret text, uid uuid, acct text,
                                                       charges boolean, details boolean, live boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not pagewright.functions_secret_ok(secret) then raise exception 'Not allowed.' using errcode = '42501'; end if;
  if not pagewright.sales_mode_ok(live) then raise exception 'Stripe key and site mode differ.' using errcode = '22023'; end if;
  if acct !~ '^acct_[A-Za-z0-9]+$' then raise exception 'Bad account id.' using errcode = '22023'; end if;
  insert into pagewright.seller_accounts (owner, livemode, stripe_account_id, charges_enabled, details_submitted, updated_at)
  values (uid, live, acct, coalesce(charges, false), coalesce(details, false), now())
  on conflict (owner, livemode) do update
    set charges_enabled = excluded.charges_enabled,
        details_submitted = excluded.details_submitted,
        updated_at = now()
    -- A publisher's account id never changes once set.
    where pagewright.seller_accounts.stripe_account_id = excluded.stripe_account_id;
end;
$$;

create or replace function pagewright.sales_update_account(secret text, acct text,
                                                           charges boolean, details boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not pagewright.functions_secret_ok(secret) then raise exception 'Not allowed.' using errcode = '42501'; end if;
  update pagewright.seller_accounts
     set charges_enabled = coalesce(charges, false), details_submitted = coalesce(details, false), updated_at = now()
   where stripe_account_id = acct;
end;
$$;

-- What checkout needs about a book. The price always comes from here, never from the browser.
create or replace function pagewright.sales_checkout_info(secret text, pub_id uuid, buyer_id uuid, live boolean)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare p record; s record;
begin
  if not pagewright.functions_secret_ok(secret) then raise exception 'Not allowed.' using errcode = '42501'; end if;
  if not pagewright.sales_mode_ok(live) then return jsonb_build_object('error', 'Payments are being set up. Try again later.'); end if;
  select id, owner, title, price_cents, currency, status, visibility into p
    from pagewright.publications where id = pub_id;
  if not found or p.status <> 'published' or p.visibility <> 'public' or p.price_cents is null then
    return jsonb_build_object('error', 'This publication is not for sale.');
  end if;
  if p.owner = buyer_id then return jsonb_build_object('error', 'This is your own publication.'); end if;
  if exists (select 1 from pagewright.purchases pu
              where pu.publication_id = p.id and pu.buyer = buyer_id and pu.status = 'paid' and pu.livemode = live) then
    return jsonb_build_object('already', true);
  end if;
  select stripe_account_id, charges_enabled into s from pagewright.seller_accounts where owner = p.owner and livemode = live;
  if not found or not s.charges_enabled then
    return jsonb_build_object('error', 'The publisher cannot take payments right now.');
  end if;
  return jsonb_build_object('title', p.title, 'price_cents', p.price_cents, 'currency', p.currency,
                            'account', s.stripe_account_id);
end;
$$;

create or replace function pagewright.sales_record_purchase(secret text, session_id text, pub_id uuid,
    buyer_id uuid, amount integer, cur text, fee integer, payment_intent text, live boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not pagewright.functions_secret_ok(secret) then raise exception 'Not allowed.' using errcode = '42501'; end if;
  -- Recorded whatever the mode (the event is signed by Stripe), tagged with it; only rows of the
  -- site's current mode ever unlock anything.
  insert into pagewright.purchases (publication_id, buyer, livemode, amount_cents, currency, fee_cents,
                                    stripe_session_id, stripe_payment_intent)
  values (pub_id, buyer_id, coalesce(live, false), amount, lower(cur), greatest(coalesce(fee, 0), 0), session_id, payment_intent)
  on conflict (stripe_session_id) do nothing;
end;
$$;

create or replace function pagewright.sales_mark_refunded(secret text, payment_intent text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not pagewright.functions_secret_ok(secret) then raise exception 'Not allowed.' using errcode = '42501'; end if;
  update pagewright.purchases set status = 'refunded' where stripe_payment_intent = payment_intent;
end;
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'pagewright.sales_get_seller(text, uuid, boolean)',
    'pagewright.sales_set_seller(text, uuid, text, boolean, boolean, boolean)',
    'pagewright.sales_update_account(text, text, boolean, boolean)',
    'pagewright.sales_checkout_info(text, uuid, uuid, boolean)',
    'pagewright.sales_record_purchase(text, text, uuid, uuid, integer, text, integer, text, boolean)',
    'pagewright.sales_mark_refunded(text, text)'
  ] loop
    execute format('revoke all on function %s from public', f);
    execute format('grant execute on function %s to anon, authenticated', f);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Rules for books for sale
-- ---------------------------------------------------------------------------
create or replace function pagewright.check_sale()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- People who bought a publication keep it: it stays published and public.
  if tg_op = 'UPDATE' and (new.status <> 'published' or new.visibility <> 'public')
     and exists (select 1 from pagewright.purchases pu
                  where pu.publication_id = new.id and pu.status = 'paid' and pu.livemode = pagewright.sales_live()) then
    raise exception 'People have bought this publication, so it stays published and public.'
      using errcode = 'P0001', hint = 'pagewright_sale';
  end if;
  if new.price_cents is null then return new; end if;
  if new.visibility <> 'public' then
    raise exception 'Publications for sale must be public.' using errcode = 'P0001', hint = 'pagewright_sale';
  end if;
  if (tg_op = 'INSERT' or old.price_cents is null or old.price_cents <> new.price_cents or old.currency <> new.currency)
     and not exists (select 1 from pagewright.seller_accounts s
                      where s.owner = new.owner and s.charges_enabled and s.livemode = pagewright.sales_live()) then
    raise exception 'Connect Stripe under Dashboard, Sales before setting a price.' using errcode = 'P0001', hint = 'pagewright_sale';
  end if;
  return new;
end;
$$;
revoke all on function pagewright.check_sale() from public;
drop trigger if exists publications_sale_check on pagewright.publications;
create trigger publications_sale_check
  before insert or update of price_cents, currency, visibility, status on pagewright.publications
  for each row execute function pagewright.check_sale();

-- ---------------------------------------------------------------------------
-- Storage: who may open a file of a book for sale in the locked bucket.
-- The owner already can (0006). Everyone gets the cover and the preview pages; buyers get all.
-- ---------------------------------------------------------------------------
create or replace function pagewright.can_read_sale_object(obj text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  parts text[] := storage.foldername(obj);
  pid uuid;
  p record;
  total integer;
begin
  if coalesce(array_length(parts, 1), 0) < 2 then return false; end if;
  begin pid := parts[2]::uuid; exception when others then return false; end;
  select id, owner, cover_path, price_cents, preview_pages, status, visibility into p
    from pagewright.publications where id = pid and owner::text = parts[1];
  if not found or p.price_cents is null or p.status <> 'published' or p.visibility <> 'public' then
    return false;
  end if;
  if obj = p.cover_path then return true; end if;
  if auth.uid() is not null and exists (
    select 1 from pagewright.purchases pu
     where pu.publication_id = p.id and pu.buyer = auth.uid() and pu.status = 'paid'
       and pu.livemode = pagewright.sales_live()) then
    return true;
  end if;
  -- The first preview_pages pages by position are free (idx is a sort key, not a page number).
  -- At least one page always stays behind the paywall.
  select count(*) into total from pagewright.pages pg where pg.publication_id = p.id;
  return exists (
    select 1 from pagewright.pages pg
     where pg.publication_id = p.id
       and obj in (pg.path, pg.thumb_path, pg.poster_path)
       and (select count(*) from pagewright.pages q
             where q.publication_id = p.id and q.idx < pg.idx) < least(p.preview_pages, total - 1));
end;
$$;
revoke all on function pagewright.can_read_sale_object(text) from public;
grant execute on function pagewright.can_read_sale_object(text) to anon, authenticated;

drop policy if exists "pagewright_sale_read" on storage.objects;
create policy "pagewright_sale_read"
  on storage.objects for select
  to anon, authenticated
  using (bucket_id = 'pagewright-private' and pagewright.can_read_sale_object(name));
