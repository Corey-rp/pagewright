-- Pagewright 0016: delete my Pagewright account (privacy: erasure).
--
-- Run after 0001-0015, in the SQL Editor of the project that holds the "pagewright" schema.
-- Safe to run more than once. Changes nothing outside the "pagewright" schema, and never touches
-- auth.users: the sign-in is shared with other services in the same Supabase project and stays.
--
-- What it adds
--   purchases.buyer becomes nullable with "on delete set null", so sellers keep their sale records.
--   pagewright.my_deletion_blockers()  read-only: what stops the signed-in user from deleting
--                                      their Pagewright data (a running plan subscription, books
--                                      with buyers) plus whether a Stripe seller account is linked.
--   pagewright.delete_my_data()        deletes the signed-in user's rows in every Pagewright table,
--                                      in foreign-key order, in one transaction. Returns row counts.
--
-- How it is kept safe
--   * Both functions are SECURITY DEFINER with set search_path = '' and act only on auth.uid().
--     There is no user id parameter, so nobody can delete someone else's data.
--   * delete_my_data() re-checks the blockers itself. If a subscription is running or any of the
--     user's publications has a purchase, it raises an error and deletes nothing. (Purchases keep
--     "on delete restrict" on publications from 0011, so the database would refuse as well.)
--   * Storage files are NOT deleted here (SQL cannot do that safely). The site deletes them first,
--     as the user, under the user's own folder in pagewright-media and pagewright-private, using the
--     existing storage policies. Then it calls delete_my_data().

-- Keep sales records when a buyer leaves. A purchase is also the seller's sale record (amount, fee,
-- date, refund status), so deleting a buyer's account must not erase it. The buyer link becomes
-- null instead, and that row then opens nothing for anyone (every access check compares
-- buyer = auth.uid(), which is never true for null).
alter table pagewright.purchases alter column buyer drop not null;
do $$
declare c text;
begin
  for c in
    select con.conname
      from pg_constraint con
      join pg_attribute att on att.attrelid = con.conrelid and att.attnum = any (con.conkey)
     where con.conrelid = 'pagewright.purchases'::regclass and con.contype = 'f' and att.attname = 'buyer'
  loop
    execute format('alter table pagewright.purchases drop constraint %I', c);
  end loop;
end $$;
alter table pagewright.purchases
  add constraint purchases_buyer_fkey foreign key (buyer)
  references pagewright.profiles (id) on delete set null;

create or replace function pagewright.my_deletion_blockers()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  sub_status text;
  buyer_rows integer;
  buyer_pubs integer;
  seller boolean;
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;

  select s.status into sub_status
    from pagewright.subscriptions s
   where s.owner = me and s.livemode = pagewright.sales_live() and s.stripe_subscription_id is not null
     and s.status not in ('canceled', 'incomplete_expired')
   order by s.livemode desc
   limit 1;

  select count(*), count(distinct pu.publication_id) into buyer_rows, buyer_pubs
    from pagewright.purchases pu
    join pagewright.publications p on p.id = pu.publication_id
   where p.owner = me;

  select exists (select 1 from pagewright.seller_accounts a where a.owner = me) into seller;

  return jsonb_build_object(
    'subscription_status', sub_status,
    'has_running_subscription', sub_status is not null,
    'books_with_buyers', buyer_pubs,
    'purchases_of_my_books', buyer_rows,
    'seller_connected', seller
  );
end;
$$;

create or replace function pagewright.delete_my_data()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  b jsonb;
  n integer;
  counts jsonb := '{}'::jsonb;
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;

  -- Server-side blockers, whatever the browser did.
  b := pagewright.my_deletion_blockers();
  if (b ->> 'has_running_subscription')::boolean then
    raise exception 'Your plan subscription is still running. Cancel it under Manage billing first.'
      using errcode = 'P0001', hint = 'pagewright_delete_subscription';
  end if;
  if coalesce((b ->> 'books_with_buyers')::integer, 0) > 0 then
    raise exception 'People have bought one or more of your publications, so your account cannot be deleted here. Contact support.'
      using errcode = 'P0001', hint = 'pagewright_delete_buyers';
  end if;

  -- Children first, so every step is safe whatever the cascade rules say.
  delete from pagewright.reading_sessions rs
   where rs.publication_id in (select p.id from pagewright.publications p where p.owner = me);
  get diagnostics n = row_count; counts := counts || jsonb_build_object('reading_sessions', n);

  -- Comments the user wrote anywhere, and every comment on the user's publications.
  delete from pagewright.comments c
   where c.author = me
      or c.publication_id in (select p.id from pagewright.publications p where p.owner = me);
  get diagnostics n = row_count; counts := counts || jsonb_build_object('comments', n);

  -- The user's collections, and the user's publications wherever someone has shelved them.
  delete from pagewright.collection_items ci
   where ci.collection_id in (select c.id from pagewright.collections c where c.owner = me)
      or ci.publication_id in (select p.id from pagewright.publications p where p.owner = me);
  get diagnostics n = row_count; counts := counts || jsonb_build_object('collection_items', n);

  delete from pagewright.collections c where c.owner = me;
  get diagnostics n = row_count; counts := counts || jsonb_build_object('collections', n);

  delete from pagewright.pages pg
   where pg.publication_id in (select p.id from pagewright.publications p where p.owner = me);
  get diagnostics n = row_count; counts := counts || jsonb_build_object('pages', n);

  delete from pagewright.publications p where p.owner = me;
  get diagnostics n = row_count; counts := counts || jsonb_build_object('publications', n);

  -- What the user bought as a reader: their access ends, but the row stays as the seller's sale record.
  update pagewright.purchases pu set buyer = null where pu.buyer = me;
  get diagnostics n = row_count; counts := counts || jsonb_build_object('purchases_as_buyer', n);

  delete from pagewright.subscriptions s where s.owner = me;
  get diagnostics n = row_count; counts := counts || jsonb_build_object('subscriptions', n);

  delete from pagewright.seller_accounts a where a.owner = me;
  get diagnostics n = row_count; counts := counts || jsonb_build_object('seller_accounts', n);

  -- Profile last (display name, handle, bio, socials, plan and branding settings live on this row).
  delete from pagewright.profiles pr where pr.id = me;
  get diagnostics n = row_count; counts := counts || jsonb_build_object('profiles', n);

  return counts;
end;
$$;

revoke all on function pagewright.my_deletion_blockers() from public, anon;
revoke all on function pagewright.delete_my_data() from public, anon;
grant execute on function pagewright.my_deletion_blockers() to authenticated;
grant execute on function pagewright.delete_my_data() to authenticated;

notify pgrst, 'reload schema';
