-- Pagewright 0009: collections (named shelves of publications on a publisher's profile).
--
-- Run after 0008_stats.sql, in the SQL Editor of the project that holds the "pagewright"
-- schema. Safe to run more than once. Changes nothing outside the "pagewright" schema.
--
-- Anyone can see a publisher's collections, but a collection only ever shows publications the
-- reader may see anyway (public ones; owners also see their own unlisted and private ones).
-- Free accounts can have up to 3 collections; Starter, Pro and Team have no limit.

create table if not exists pagewright.collections (
  id          uuid primary key default gen_random_uuid(),
  owner       uuid not null default auth.uid() references pagewright.profiles (id) on delete cascade,
  title       text not null check (char_length(btrim(title)) between 1 and 80),
  description text not null default '' check (char_length(description) <= 400),
  position    integer not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists collections_owner_idx on pagewright.collections (owner, position);

create table if not exists pagewright.collection_items (
  collection_id  uuid not null references pagewright.collections (id) on delete cascade,
  publication_id uuid not null references pagewright.publications (id) on delete cascade,
  position       integer not null default 0,
  created_at     timestamptz not null default now(),
  primary key (collection_id, publication_id)
);
create index if not exists collection_items_pub_idx on pagewright.collection_items (publication_id);

revoke all on pagewright.collections, pagewright.collection_items from public, anon, authenticated;
grant select on pagewright.collections, pagewright.collection_items to anon, authenticated;
grant insert (title, description, position) on pagewright.collections to authenticated;
grant update (title, description, position) on pagewright.collections to authenticated;
grant delete on pagewright.collections to authenticated;
grant insert (collection_id, publication_id, position) on pagewright.collection_items to authenticated;
grant update (position) on pagewright.collection_items to authenticated;
grant delete on pagewright.collection_items to authenticated;

alter table pagewright.collections enable row level security;
alter table pagewright.collection_items enable row level security;

-- collections
drop policy if exists "Collections are readable by everyone" on pagewright.collections;
create policy "Collections are readable by everyone"
  on pagewright.collections for select
  to anon, authenticated
  using (true);

drop policy if exists "Users manage their own collections" on pagewright.collections;
create policy "Users manage their own collections"
  on pagewright.collections for all
  to authenticated
  using (owner = (select auth.uid()))
  with check (owner = (select auth.uid()));

-- items: readable when the publication itself is readable by the caller
drop policy if exists "Collection items follow their publication" on pagewright.collection_items;
create policy "Collection items follow their publication"
  on pagewright.collection_items for select
  to anon, authenticated
  using (exists (
    select 1 from pagewright.publications p
    where p.id = collection_items.publication_id
      and (p.owner = (select auth.uid()) or (p.status = 'published' and p.visibility = 'public'))
  ));

-- Only your own publications, only in your own collections.
drop policy if exists "Users add their own publications to their own collections" on pagewright.collection_items;
create policy "Users add their own publications to their own collections"
  on pagewright.collection_items for insert
  to authenticated
  with check (
    exists (select 1 from pagewright.collections c where c.id = collection_items.collection_id and c.owner = (select auth.uid()))
    and exists (select 1 from pagewright.publications p where p.id = collection_items.publication_id and p.owner = (select auth.uid()))
  );

drop policy if exists "Users reorder items in their own collections" on pagewright.collection_items;
create policy "Users reorder items in their own collections"
  on pagewright.collection_items for update
  to authenticated
  using (exists (select 1 from pagewright.collections c where c.id = collection_items.collection_id and c.owner = (select auth.uid())))
  with check (exists (select 1 from pagewright.collections c where c.id = collection_items.collection_id and c.owner = (select auth.uid())));

drop policy if exists "Users remove items from their own collections" on pagewright.collection_items;
create policy "Users remove items from their own collections"
  on pagewright.collection_items for delete
  to authenticated
  using (exists (select 1 from pagewright.collections c where c.id = collection_items.collection_id and c.owner = (select auth.uid())));

-- Replaces a collection's items in one step (delete, then insert in order). It runs with the
-- caller's own rights (security invoker), so the policies above still decide what is allowed.
create or replace function pagewright.set_collection_items(cid uuid, pub_ids uuid[])
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if cardinality(coalesce(pub_ids, '{}')) > 500 then
    raise exception 'A collection can hold up to 500 publications.' using errcode = '23514';
  end if;
  delete from pagewright.collection_items where collection_id = cid;
  insert into pagewright.collection_items (collection_id, publication_id, position)
  select cid, x.id, x.n::integer - 1
    from unnest(coalesce(pub_ids, '{}')) with ordinality as x(id, n);
end;
$$;
revoke all on function pagewright.set_collection_items(uuid, uuid[]) from public;
grant execute on function pagewright.set_collection_items(uuid, uuid[]) to authenticated;

-- Free accounts: at most 3 collections.
create or replace function pagewright.check_collection_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner_plan text;
begin
  select coalesce(pr.plan, 'free') into owner_plan from pagewright.profiles pr where pr.id = new.owner;
  if coalesce(owner_plan, 'free') = 'free'
     and (select count(*) from pagewright.collections c where c.owner = new.owner) >= 3 then
    raise exception 'Free accounts can have up to 3 collections.'
      using errcode = 'P0001', hint = 'pagewright_plan';
  end if;
  return new;
end;
$$;
revoke all on function pagewright.check_collection_limit() from public;

drop trigger if exists collections_limit on pagewright.collections;
create trigger collections_limit
  before insert on pagewright.collections
  for each row execute function pagewright.check_collection_limit();

drop trigger if exists collections_updated_at on pagewright.collections;
create trigger collections_updated_at
  before update on pagewright.collections
  for each row execute function pagewright.set_updated_at();

notify pgrst, 'reload schema';
