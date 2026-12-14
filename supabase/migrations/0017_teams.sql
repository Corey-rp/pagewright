-- Pagewright 0017: Team plan features (shared library, roles, team profile, shared statistics).
--
-- Run after 0001-0016, in the SQL Editor of the project that holds the "pagewright" schema.
-- Safe to run more than once. Billing is NOT part of this file: a later change adds the card
-- checkout that sets teams.seat_limit. Until then, set it by hand if a team needs other than 5.
--
-- What this touches outside the "pagewright" schema
--   * Eight storage policies named "pagewright_team_*" on storage.objects. Each one checks
--     bucket_id and calls pagewright.can_team_object(), so none of them widens access to any
--     other bucket, to a member's personal books or to an owner's brand/ folder.
--   * Nothing else. auth.users is not read: people are invited by Pagewright username only,
--     because this project does not confirm email addresses at sign-up, so an email match could
--     be claimed by anyone who signs up with someone else's address.
--
-- The core rule
--   A team book is OWNED by the team owner: publications.owner = teams.owner and
--   publications.team_id = the team. Files stay under <owner id>/<publication id>/. Plan
--   triggers, sales checks and owner_branding() keep working unchanged, and a member who deletes
--   their account can never wipe the team's files.
--
-- Who may do what (only while the team owner is on the Team plan right now)
--   owner   everything, including members, invites, team profile, deleting any team book
--   editor  add books to the team, edit pages and details, delete the books they created,
--           read and moderate comments
--   viewer  read the team's books (also private and draft ones) and the team statistics
--   After a downgrade my_teams() is empty, so members lose access at once. The owner keeps
--   every book, and the team page returns not found.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table if not exists pagewright.teams (
  id            uuid primary key default gen_random_uuid(),
  owner         uuid not null unique references pagewright.profiles (id) on delete cascade,
  handle        text unique check (handle ~ '^[a-z0-9_]{3,30}$'),
  name          text not null check (char_length(name) between 1 and 80),
  bio           text not null default '' check (char_length(bio) <= 280),
  seat_limit    integer not null default 5 check (seat_limit between 1 and 25),
  invites_day   date,
  invites_today integer not null default 0,
  created_at    timestamptz not null default now()
);

create table if not exists pagewright.team_members (
  team_id    uuid not null references pagewright.teams (id) on delete cascade,
  user_id    uuid not null references pagewright.profiles (id) on delete cascade,
  role       text not null check (role in ('owner', 'editor', 'viewer')),
  created_at timestamptz not null default now(),
  primary key (team_id, user_id)
);
create unique index if not exists team_members_one_owner on pagewright.team_members (team_id) where role = 'owner';
create index if not exists team_members_user_idx on pagewright.team_members (user_id);

create table if not exists pagewright.team_invites (
  id         uuid primary key default gen_random_uuid(),
  team_id    uuid not null references pagewright.teams (id) on delete cascade,
  invitee    uuid not null references pagewright.profiles (id) on delete cascade,
  invited_by uuid references pagewright.profiles (id) on delete set null,
  role       text not null check (role in ('editor', 'viewer')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '14 days'),
  unique (team_id, invitee)
);
create index if not exists team_invites_invitee_idx on pagewright.team_invites (invitee);

alter table pagewright.publications
  add column if not exists team_id uuid references pagewright.teams (id) on delete set null,
  add column if not exists created_by uuid references pagewright.profiles (id) on delete set null;
create index if not exists publications_team_idx on pagewright.publications (team_id) where team_id is not null;

-- Table privileges: nothing is client-writable except publications.team_id on INSERT. Teams,
-- members and invites change only through the SECURITY DEFINER functions below.
revoke all on pagewright.teams, pagewright.team_members, pagewright.team_invites from public, anon, authenticated;
grant select (id, handle, name, bio) on pagewright.teams to anon, authenticated;
grant select on pagewright.team_members to authenticated;
grant select on pagewright.team_invites to authenticated;
-- INSERT only: nobody can move a book between teams by updating team_id (move_pub_* do it).
grant insert (team_id) on pagewright.publications to authenticated;

alter table pagewright.teams enable row level security;
alter table pagewright.team_members enable row level security;
alter table pagewright.team_invites enable row level security;

-- created_by is always the caller (it is not a granted column; the trigger sets it).
create or replace function pagewright.set_created_by()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.created_by := auth.uid();
  return new;
end;
$$;
revoke all on function pagewright.set_created_by() from public;

drop trigger if exists publications_created_by on pagewright.publications;
create trigger publications_created_by
  before insert on pagewright.publications
  for each row execute function pagewright.set_created_by();

-- ---------------------------------------------------------------------------
-- Helpers. Every team rule goes through my_teams(), so a downgrade ends access at once.
-- ---------------------------------------------------------------------------
create or replace function pagewright.my_teams(min_role text default 'viewer')
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(tm.team_id), '{}'::uuid[])
    from pagewright.team_members tm
    join pagewright.teams t on t.id = tm.team_id
    join pagewright.profiles o on o.id = t.owner and o.plan = 'team'
   where tm.user_id = auth.uid()
     and (case tm.role when 'owner' then 3 when 'editor' then 2 when 'viewer' then 1 else 0 end)
         >= (case min_role when 'owner' then 3 when 'editor' then 2 when 'viewer' then 1 else 99 end);
$$;
revoke all on function pagewright.my_teams(text) from public;
grant execute on function pagewright.my_teams(text) to anon, authenticated;

create or replace function pagewright.team_owner(t uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select tt.owner from pagewright.teams tt where tt.id = t;
$$;
revoke all on function pagewright.team_owner(uuid) from public;
grant execute on function pagewright.team_owner(uuid) to anon, authenticated;

-- True while the team's owner is on the Team plan.
create or replace function pagewright.team_active(t uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from pagewright.teams tt
      join pagewright.profiles o on o.id = tt.owner and o.plan = 'team'
     where tt.id = t);
$$;
revoke all on function pagewright.team_active(uuid) from public;
grant execute on function pagewright.team_active(uuid) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Policies on the new tables
-- ---------------------------------------------------------------------------
drop policy if exists "Teams are readable by everyone" on pagewright.teams;
create policy "Teams are readable by everyone"
  on pagewright.teams for select
  to anon, authenticated
  using (true);

drop policy if exists "Members read their team's members" on pagewright.team_members;
create policy "Members read their team's members"
  on pagewright.team_members for select
  to authenticated
  using (team_id = any ((select pagewright.my_teams('viewer'))::uuid[]));

drop policy if exists "Invitees and team owners read invites" on pagewright.team_invites;
create policy "Invitees and team owners read invites"
  on pagewright.team_invites for select
  to authenticated
  using (invitee = (select auth.uid()) or pagewright.team_owner(team_id) = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- Publications. New PERMISSIVE policies, each requiring team_id is not null, so books without a
-- team behave exactly as before.
-- ---------------------------------------------------------------------------
drop policy if exists "Team members read team publications" on pagewright.publications;
create policy "Team members read team publications"
  on pagewright.publications for select
  to authenticated
  using (team_id is not null and team_id = any ((select pagewright.my_teams('viewer'))::uuid[]));

drop policy if exists "Team editors add team publications" on pagewright.publications;
create policy "Team editors add team publications"
  on pagewright.publications for insert
  to authenticated
  with check (
    team_id is not null
    and team_id = any ((select pagewright.my_teams('editor'))::uuid[])
    and owner = pagewright.team_owner(team_id)
  );

drop policy if exists "Team editors update team publications" on pagewright.publications;
create policy "Team editors update team publications"
  on pagewright.publications for update
  to authenticated
  using (team_id is not null and team_id = any ((select pagewright.my_teams('editor'))::uuid[]))
  with check (team_id is not null and team_id = any ((select pagewright.my_teams('editor'))::uuid[]));

drop policy if exists "Team owners and creators delete team publications" on pagewright.publications;
create policy "Team owners and creators delete team publications"
  on pagewright.publications for delete
  to authenticated
  using (
    team_id is not null
    and (
      team_id = any ((select pagewright.my_teams('owner'))::uuid[])
      or (team_id = any ((select pagewright.my_teams('editor'))::uuid[]) and created_by = (select auth.uid()))
    )
  );

-- Without this, the owner-insert policy from 0001 (owner = auth.uid()) would let anyone attach
-- their own new book to someone else's team. A book may only join a team its creator edits, and
-- its owner must be that team's owner. (Insert only: team_id has no update grant, so an update
-- cannot change it, and the owner of a downgraded team must keep editing their own books.)
drop policy if exists "A book may only join a team its creator edits" on pagewright.publications;
create policy "A book may only join a team its creator edits"
  on pagewright.publications as restrictive for insert
  to authenticated
  with check (
    team_id is null
    or (team_id = any ((select pagewright.my_teams('editor'))::uuid[]) and owner = pagewright.team_owner(team_id))
  );

-- ---------------------------------------------------------------------------
-- Pages follow the parent book
-- ---------------------------------------------------------------------------
drop policy if exists "Team members read team pages" on pagewright.pages;
create policy "Team members read team pages"
  on pagewright.pages for select
  to authenticated
  using (exists (
    select 1 from pagewright.publications p
     where p.id = pages.publication_id
       and p.team_id is not null
       and p.team_id = any ((select pagewright.my_teams('viewer'))::uuid[])
  ));

drop policy if exists "Team editors add team pages" on pagewright.pages;
create policy "Team editors add team pages"
  on pagewright.pages for insert
  to authenticated
  with check (exists (
    select 1 from pagewright.publications p
     where p.id = pages.publication_id
       and p.team_id is not null
       and p.team_id = any ((select pagewright.my_teams('editor'))::uuid[])
  ));

drop policy if exists "Team editors update team pages" on pagewright.pages;
create policy "Team editors update team pages"
  on pagewright.pages for update
  to authenticated
  using (exists (
    select 1 from pagewright.publications p
     where p.id = pages.publication_id
       and p.team_id is not null
       and p.team_id = any ((select pagewright.my_teams('editor'))::uuid[])
  ))
  with check (exists (
    select 1 from pagewright.publications p
     where p.id = pages.publication_id
       and p.team_id is not null
       and p.team_id = any ((select pagewright.my_teams('editor'))::uuid[])
  ));

drop policy if exists "Team editors delete team pages" on pagewright.pages;
create policy "Team editors delete team pages"
  on pagewright.pages for delete
  to authenticated
  using (exists (
    select 1 from pagewright.publications p
     where p.id = pages.publication_id
       and p.team_id is not null
       and p.team_id = any ((select pagewright.my_teams('editor'))::uuid[])
  ));

-- A page may only be written into a book the caller owns or edits, so an editor cannot move
-- pages out of a team book into a book they do not control (nothing in the app updates
-- pages.publication_id; savePages inserts new rows and deletes old ones).
drop policy if exists "Pages stay in a book the caller may edit" on pagewright.pages;
create policy "Pages stay in a book the caller may edit"
  on pagewright.pages as restrictive for update
  to authenticated
  with check (exists (
    select 1 from pagewright.publications p
     where p.id = pages.publication_id
       and (p.owner = (select auth.uid())
            or (p.team_id is not null and p.team_id = any ((select pagewright.my_teams('editor'))::uuid[])))
  ));

-- ---------------------------------------------------------------------------
-- Comments: the policies of 0004/0006 plus the team (team_id is not null is implied by
-- "team_id = any(...)", which is never true for null)
-- ---------------------------------------------------------------------------
drop policy if exists "Comments on published publications are readable" on pagewright.comments;
create policy "Comments on published publications are readable"
  on pagewright.comments for select
  to anon, authenticated
  using (exists (
    select 1 from pagewright.publications p
    where p.id = comments.publication_id
      and (
        p.owner = (select auth.uid())
        or (p.team_id is not null and p.team_id = any ((select pagewright.my_teams('viewer'))::uuid[]))
        or (p.status = 'published' and (
          p.visibility = 'public'
          or (p.visibility = 'unlisted' and p.id = (select pagewright.requested_pub()))
        ))
      )
  ));

drop policy if exists "Signed-in users can comment where comments are on" on pagewright.comments;
create policy "Signed-in users can comment where comments are on"
  on pagewright.comments for insert
  to authenticated
  with check (
    author = (select auth.uid())
    and exists (
      select 1 from pagewright.publications p
      where p.id = comments.publication_id
        and p.status = 'published'
        and p.allow_comments
        and (
          p.visibility = 'public'
          or (p.visibility = 'unlisted' and p.id = (select pagewright.requested_pub()))
          or p.owner = (select auth.uid())
          or (p.team_id is not null and p.team_id = any ((select pagewright.my_teams('viewer'))::uuid[]))
        )
    )
  );

drop policy if exists "Authors and publication owners can delete comments" on pagewright.comments;
create policy "Authors and publication owners can delete comments"
  on pagewright.comments for delete
  to authenticated
  using (
    author = (select auth.uid())
    or exists (
      select 1 from pagewright.publications p
      where p.id = comments.publication_id
        and (
          p.owner = (select auth.uid())
          or (p.team_id is not null and p.team_id = any ((select pagewright.my_teams('editor'))::uuid[]))
        )
    )
  );

-- ---------------------------------------------------------------------------
-- Statistics
-- ---------------------------------------------------------------------------
-- record_reading(): as 0008, but the team's own reading is not counted.
create or replace function pagewright.record_reading(
  sid uuid, pub_id uuid, read_pages integer[], secs integer default 0, is_embed boolean default false
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  pub record;
  real_pages integer;
  today date := (now() at time zone 'utc')::date;
  clean smallint[];
begin
  if sid is null or pub_id is null then return; end if;
  -- Bound the work a single anonymous call can cause.
  if cardinality(coalesce(read_pages, '{}')) > 300 then return; end if;
  select p.owner, p.page_count, p.status, p.visibility, p.team_id into pub
    from pagewright.publications p where p.id = pub_id;
  if not found or pub.status <> 'published' or pub.visibility = 'private' then return; end if;
  if pub.owner = auth.uid() then return; end if;
  -- The team's own reading is not counted.
  if pub.team_id is not null and pub.team_id = any (pagewright.my_teams('viewer')) then return; end if;
  -- Caps on new sessions, so a script cannot fill the database: 20,000 per publication and
  -- 100,000 across the whole site per UTC day. A session already open can still be updated.
  if not exists (select 1 from pagewright.reading_sessions r where r.id = sid) and (
       (select count(*) from pagewright.reading_sessions r where r.publication_id = pub_id and r.day = today) >= 20000
       or (select count(*) from pagewright.reading_sessions r where r.day = today) >= 100000) then
    return;
  end if;
  -- Page numbers are checked against the pages the publication really has (page_count is
  -- written by the publisher, so it is not trusted here).
  select count(*) into real_pages from pagewright.pages pg where pg.publication_id = pub_id;

  -- Keep only real page numbers (1 to page_count), each once.
  select coalesce(array_agg(distinct x order by x), '{}')::smallint[] into clean
    from unnest(coalesce(read_pages, '{}')) x
   where x between 1 and least(greatest(real_pages, 1), 32767);
  if cardinality(clean) = 0 then return; end if;

  insert into pagewright.reading_sessions as r (id, publication_id, pages, last_page, seconds, embed)
  values (sid, pub_id, clean, clean[cardinality(clean)], least(greatest(coalesce(secs, 0), 0), 86400), coalesce(is_embed, false))
  on conflict (id) do update
    set pages = (select array_agg(distinct y order by y) from unnest(r.pages || excluded.pages) y),
        last_page = greatest(r.last_page, excluded.last_page),
        seconds = greatest(r.seconds, excluded.seconds),
        updated_at = now()
    -- A session id belongs to one publication and only stays open for a day.
    where r.publication_id = excluded.publication_id
      and r.created_at > now() - interval '1 day';
end;
$$;
revoke all on function pagewright.record_reading(uuid, uuid, integer[], integer, boolean) from public;
grant execute on function pagewright.record_reading(uuid, uuid, integer[], integer, boolean) to anon, authenticated;

-- get_stats(): personal books, plus the owner's books of a paused team (an active team's books
-- are counted by team_stats()).
create or replace function pagewright.get_stats(pub_id uuid default null, days integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  owner_plan text;
  max_days integer;
  since date;
  full_stats boolean;
  result jsonb;
begin
  if uid is null then
    raise exception 'Sign in to see statistics.' using errcode = '42501';
  end if;
  if pub_id is not null and not exists (
    select 1 from pagewright.publications p where p.id = pub_id and p.owner = uid
       and (p.team_id is null or not pagewright.team_active(p.team_id))
  ) then
    raise exception 'That publication is not yours.' using errcode = '42501';
  end if;

  select coalesce(pr.plan, 'free') into owner_plan from pagewright.profiles pr where pr.id = uid;
  owner_plan := coalesce(owner_plan, 'free');
  max_days := case owner_plan when 'free' then 0 when 'starter' then 30 else 3650 end;
  full_stats := owner_plan in ('pro', 'team');
  days := least(greatest(coalesce(days, 30), 1), greatest(max_days, 1));
  since := (now() at time zone 'utc')::date - (days - 1);

  with s as (
    select r.publication_id, r.day, r.pages, r.last_page, r.seconds
      from pagewright.reading_sessions r
      join pagewright.publications p on p.id = r.publication_id
     where p.owner = uid
       and (p.team_id is null or not pagewright.team_active(p.team_id))
       and (pub_id is null or r.publication_id = pub_id)
       and r.day >= since
       and max_days > 0
  )
  select jsonb_build_object(
    'plan', owner_plan,
    'days', days,
    'max_days', max_days,
    'since', since,
    'full', full_stats,
    'readers', (select count(*) from s),
    'avg_pages', (select round(avg(cardinality(pages))::numeric, 1) from s),
    'avg_seconds', (select round(avg(seconds))::integer from s),
    'by_day', coalesce((
      select jsonb_agg(jsonb_build_object('day', d, 'readers', n) order by d)
        from (select day as d, count(*) as n from s group by day) x), '[]'::jsonb),
    'by_pub', case when pub_id is null then coalesce((
      select jsonb_agg(jsonb_build_object('id', publication_id, 'readers', n, 'avg_pages', ap) order by n desc)
        from (select publication_id, count(*) as n, round(avg(cardinality(pages))::numeric, 1) as ap
                from s group by publication_id order by n desc limit 100) y), '[]'::jsonb) end,
    'by_page', case when full_stats and pub_id is not null then coalesce((
      select jsonb_agg(jsonb_build_object('page', pg, 'readers', n) order by pg)
        from (select pg, count(*) as n from s, unnest(s.pages) as pg group by pg) z), '[]'::jsonb) end,
    'stops', case when full_stats and pub_id is not null then coalesce((
      select jsonb_agg(jsonb_build_object('page', last_page, 'readers', n) order by last_page)
        from (select last_page, count(*) as n from s group by last_page) w), '[]'::jsonb) end
  ) into result;
  return result;
end;
$$;
revoke all on function pagewright.get_stats(uuid, integer) from public;
grant execute on function pagewright.get_stats(uuid, integer) to authenticated;

-- team_stats(): the same JSON as get_stats(), for the books of a team the caller belongs to
-- (any role). The Team plan always has full statistics.
create or replace function pagewright.team_stats(t uuid, pub_id uuid default null, days integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  max_days integer := 3650;
  since date;
  result jsonb;
begin
  if uid is null then
    raise exception 'Sign in to see statistics.' using errcode = '42501';
  end if;
  if t is null or not (t = any (pagewright.my_teams('viewer'))) then
    raise exception 'That team is not available to you.' using errcode = '42501';
  end if;
  if pub_id is not null and not exists (
    select 1 from pagewright.publications p where p.id = pub_id and p.team_id = t
  ) then
    raise exception 'That publication is not in this team.' using errcode = '42501';
  end if;

  days := least(greatest(coalesce(days, 30), 1), max_days);
  since := (now() at time zone 'utc')::date - (days - 1);

  with s as (
    select r.publication_id, r.day, r.pages, r.last_page, r.seconds
      from pagewright.reading_sessions r
      join pagewright.publications p on p.id = r.publication_id
     where p.team_id = t
       and (pub_id is null or r.publication_id = pub_id)
       and r.day >= since
  )
  select jsonb_build_object(
    'plan', 'team',
    'days', days,
    'max_days', max_days,
    'since', since,
    'full', true,
    'readers', (select count(*) from s),
    'avg_pages', (select round(avg(cardinality(pages))::numeric, 1) from s),
    'avg_seconds', (select round(avg(seconds))::integer from s),
    'by_day', coalesce((
      select jsonb_agg(jsonb_build_object('day', d, 'readers', n) order by d)
        from (select day as d, count(*) as n from s group by day) x), '[]'::jsonb),
    'by_pub', case when pub_id is null then coalesce((
      select jsonb_agg(jsonb_build_object('id', publication_id, 'readers', n, 'avg_pages', ap) order by n desc)
        from (select publication_id, count(*) as n, round(avg(cardinality(pages))::numeric, 1) as ap
                from s group by publication_id order by n desc limit 100) y), '[]'::jsonb) end,
    'by_page', case when pub_id is not null then coalesce((
      select jsonb_agg(jsonb_build_object('page', pg, 'readers', n) order by pg)
        from (select pg, count(*) as n from s, unnest(s.pages) as pg group by pg) z), '[]'::jsonb) end,
    'stops', case when pub_id is not null then coalesce((
      select jsonb_agg(jsonb_build_object('page', last_page, 'readers', n) order by last_page)
        from (select last_page, count(*) as n from s group by last_page) w), '[]'::jsonb) end
  ) into result;
  return result;
end;
$$;
revoke all on function pagewright.team_stats(uuid, uuid, integer) from public, anon;
grant execute on function pagewright.team_stats(uuid, uuid, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- Sales: team books cannot be sold in this version (0011 rules kept, one more added)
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
  if new.team_id is not null then
    raise exception 'Team books cannot be sold yet. Move it out of the team first.'
      using errcode = 'P0001', hint = 'pagewright_sale';
  end if;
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

-- ---------------------------------------------------------------------------
-- Storage: a team's files are reachable only for books that belong to the team.
-- Path is <owner id>/<publication id>/<file>. The owner's brand/ folder and personal books never
-- match, because the second folder must be the id of a book with team_id set.
-- ---------------------------------------------------------------------------
create or replace function pagewright.can_team_object(obj text, min_role text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  parts text[] := storage.foldername(obj);
  pid uuid;
begin
  if coalesce(array_length(parts, 1), 0) < 2 then return false; end if;
  begin pid := parts[2]::uuid; exception when others then return false; end;
  return exists (
    select 1 from pagewright.publications p
     where p.id = pid
       and p.team_id is not null
       and p.owner::text = parts[1]
       and p.team_id = any (pagewright.my_teams(min_role)));
end;
$$;
revoke all on function pagewright.can_team_object(text, text) from public, anon;
grant execute on function pagewright.can_team_object(text, text) to authenticated;

-- Deleting files follows the row-delete rule: the team owner, or the editor who created the book.
create or replace function pagewright.can_team_object_delete(obj text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  parts text[] := storage.foldername(obj);
  pid uuid;
begin
  if coalesce(array_length(parts, 1), 0) < 2 then return false; end if;
  begin pid := parts[2]::uuid; exception when others then return false; end;
  return exists (
    select 1 from pagewright.publications p
     where p.id = pid
       and p.team_id is not null
       and p.owner::text = parts[1]
       and (p.team_id = any (pagewright.my_teams('owner'))
            or (p.team_id = any (pagewright.my_teams('editor')) and p.created_by = auth.uid())));
end;
$$;
revoke all on function pagewright.can_team_object_delete(text) from public, anon;
grant execute on function pagewright.can_team_object_delete(text) to authenticated;

drop policy if exists "pagewright_team_private_select" on storage.objects;
create policy "pagewright_team_private_select"
  on storage.objects for select
  to authenticated
  using (bucket_id = 'pagewright-private' and pagewright.can_team_object(name, 'viewer'));

drop policy if exists "pagewright_team_media_select" on storage.objects;
create policy "pagewright_team_media_select"
  on storage.objects for select
  to authenticated
  using (bucket_id = 'pagewright-media' and pagewright.can_team_object(name, 'editor'));

drop policy if exists "pagewright_team_private_insert" on storage.objects;
create policy "pagewright_team_private_insert"
  on storage.objects for insert
  to authenticated
  with check (bucket_id = 'pagewright-private' and pagewright.can_team_object(name, 'editor'));

drop policy if exists "pagewright_team_media_insert" on storage.objects;
create policy "pagewright_team_media_insert"
  on storage.objects for insert
  to authenticated
  with check (bucket_id = 'pagewright-media' and pagewright.can_team_object(name, 'editor'));

drop policy if exists "pagewright_team_private_update" on storage.objects;
create policy "pagewright_team_private_update"
  on storage.objects for update
  to authenticated
  using (bucket_id = 'pagewright-private' and pagewright.can_team_object(name, 'editor'))
  with check (bucket_id = 'pagewright-private' and pagewright.can_team_object(name, 'editor'));

drop policy if exists "pagewright_team_media_update" on storage.objects;
create policy "pagewright_team_media_update"
  on storage.objects for update
  to authenticated
  using (bucket_id = 'pagewright-media' and pagewright.can_team_object(name, 'editor'))
  with check (bucket_id = 'pagewright-media' and pagewright.can_team_object(name, 'editor'));

drop policy if exists "pagewright_team_private_delete" on storage.objects;
create policy "pagewright_team_private_delete"
  on storage.objects for delete
  to authenticated
  using (bucket_id = 'pagewright-private' and pagewright.can_team_object_delete(name));

drop policy if exists "pagewright_team_media_delete" on storage.objects;
create policy "pagewright_team_media_delete"
  on storage.objects for delete
  to authenticated
  using (bucket_id = 'pagewright-media' and pagewright.can_team_object_delete(name));

-- ---------------------------------------------------------------------------
-- Team RPCs. All are SECURITY DEFINER with search_path '' and check auth.uid() themselves.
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
  insert into pagewright.teams (owner, handle, name) values (me, h, n) returning id into tid;
  insert into pagewright.team_members (team_id, user_id, role) values (tid, me, 'owner');
  return jsonb_build_object('team_id', tid, 'handle', h, 'name', n);
end;
$$;

create or replace function pagewright.update_team(p_name text default null, p_bio text default null, p_handle text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  tm pagewright.teams;
  n text;
  b text;
  h text;
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  select * into tm from pagewright.teams t where t.owner = me for update;
  if not found then raise exception 'You do not own a team.' using errcode = 'P0001', hint = 'pagewright_team'; end if;
  n := case when p_name is null then tm.name else trim(p_name) end;
  b := case when p_bio is null then tm.bio else trim(p_bio) end;
  h := case when p_handle is null then tm.handle else lower(trim(p_handle)) end;
  if char_length(n) not between 1 and 80 then
    raise exception 'Give the team a name of up to 80 characters.' using errcode = 'P0001', hint = 'pagewright_team';
  end if;
  if char_length(b) > 280 then
    raise exception 'The team bio can have up to 280 characters.' using errcode = 'P0001', hint = 'pagewright_team';
  end if;
  if h is null or h !~ '^[a-z0-9_]{3,30}$' then
    raise exception 'The team address needs 3 to 30 letters, numbers or underscores.' using errcode = 'P0001', hint = 'pagewright_team';
  end if;
  if h is distinct from tm.handle and (
       exists (select 1 from pagewright.teams t where t.handle = h)
       or exists (select 1 from pagewright.profiles pr where pr.handle = h and pr.id <> me)) then
    raise exception 'That team address is taken.' using errcode = 'P0001', hint = 'pagewright_team';
  end if;
  update pagewright.teams set name = n, bio = b, handle = h where id = tm.id;
  return jsonb_build_object('team_id', tm.id, 'handle', h, 'name', n, 'bio', b);
end;
$$;

-- Invite by Pagewright username (handle) only. Email is deliberately not accepted: sign-up on this
-- project does not confirm email addresses, so an email match could be claimed by anyone who signs
-- up with someone else's address. Handles are public, so an unknown handle gets a plain error.
-- Only the invited account (by uid) can see, accept or decline an invitation. Attempts are limited
-- to 20 a day per team (every attempt counts). Inviting someone already invited refreshes that
-- invitation and does not need a free seat.
create or replace function pagewright.invite_member(target text, member_role text default 'editor')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  tm pagewright.teams;
  clean text := lower(trim(coalesce(target, '')));
  found_id uuid;
  used integer;
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if member_role not in ('editor', 'viewer') then
    raise exception 'Choose editor or viewer.' using errcode = 'P0001', hint = 'pagewright_team';
  end if;
  select * into tm from pagewright.teams t where t.owner = me for update;
  if not found then raise exception 'You do not own a team.' using errcode = 'P0001', hint = 'pagewright_team'; end if;
  if not pagewright.team_active(tm.id) then
    raise exception 'Your team is paused because the account is not on the Team plan.' using errcode = 'P0001', hint = 'pagewright_team_plan';
  end if;

  if left(clean, 1) = '@' then clean := substr(clean, 2); end if;
  if clean !~ '^[a-z0-9_]{3,30}$' then
    raise exception 'Invite people by their Pagewright username.' using errcode = 'P0001', hint = 'pagewright_team';
  end if;

  if tm.invites_day is distinct from (now() at time zone 'utc')::date then
    tm.invites_today := 0;
  end if;
  if tm.invites_today >= 20 then
    raise exception 'You can send 20 invitations a day. Try again tomorrow.' using errcode = 'P0001', hint = 'pagewright_team';
  end if;
  update pagewright.teams set invites_day = (now() at time zone 'utc')::date, invites_today = tm.invites_today + 1
   where id = tm.id;

  select pr.id into found_id from pagewright.profiles pr where pr.handle = clean;
  if found_id is null then
    raise exception 'No Pagewright user with that username.' using errcode = 'P0001', hint = 'pagewright_team';
  end if;
  if found_id = me or exists (select 1 from pagewright.team_members m where m.team_id = tm.id and m.user_id = found_id) then
    raise exception 'That person is already on the team.' using errcode = 'P0001', hint = 'pagewright_team';
  end if;

  delete from pagewright.team_invites i where i.team_id = tm.id and i.expires_at <= now();
  -- Seats taken, not counting the invitation this one would replace.
  select (select count(*) from pagewright.team_members m where m.team_id = tm.id)
       + (select count(*) from pagewright.team_invites i where i.team_id = tm.id and i.invitee <> found_id)
    into used;
  if used >= tm.seat_limit then
    raise exception 'All % seats are used (members and pending invitations). Remove someone or cancel an invitation first.', tm.seat_limit
      using errcode = 'P0001', hint = 'pagewright_team';
  end if;

  insert into pagewright.team_invites (team_id, invitee, invited_by, role)
  values (tm.id, found_id, me, member_role)
  on conflict (team_id, invitee) do update
    set role = excluded.role, invited_by = excluded.invited_by,
        created_at = now(), expires_at = now() + interval '14 days';
  return jsonb_build_object('ok', true, 'message', 'Invitation sent to @' || clean || '.');
end;
$$;

create or replace function pagewright.cancel_invite(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  delete from pagewright.team_invites i
   where i.id = p_id and pagewright.team_owner(i.team_id) = auth.uid();
end;
$$;

create or replace function pagewright.my_invites()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', i.id, 'team_id', i.team_id, 'team_name', t.name, 'team_handle', t.handle,
           'role', i.role, 'invited_by', coalesce(ib.display_name, ib.handle), 'expires_at', i.expires_at)
         order by i.created_at desc), '[]'::jsonb)
    from pagewright.team_invites i
    join pagewright.teams t on t.id = i.team_id
    join pagewright.profiles o on o.id = t.owner and o.plan = 'team'
    left join pagewright.profiles ib on ib.id = i.invited_by
   where i.invitee = auth.uid() and i.expires_at > now();
$$;

create or replace function pagewright.accept_invite(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  inv pagewright.team_invites;
  tm pagewright.teams;
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  select * into inv from pagewright.team_invites i
   where i.id = p_id and i.invitee = me;
  if not found then raise exception 'That invitation is no longer available.' using errcode = 'P0001', hint = 'pagewright_team'; end if;
  if inv.expires_at <= now() then
    delete from pagewright.team_invites i where i.id = inv.id;
    raise exception 'That invitation has expired. Ask the team owner to send a new one.' using errcode = 'P0001', hint = 'pagewright_team';
  end if;
  -- Lock the team row so two accepts cannot both take the last seat.
  select * into tm from pagewright.teams t where t.id = inv.team_id for update;
  if not pagewright.team_active(tm.id) then
    raise exception 'This team is paused.' using errcode = 'P0001', hint = 'pagewright_team_plan';
  end if;
  if (select count(*) from pagewright.team_members m where m.team_id = tm.id) >= tm.seat_limit then
    raise exception 'This team has no free seat.' using errcode = 'P0001', hint = 'pagewright_team';
  end if;
  insert into pagewright.team_members (team_id, user_id, role) values (tm.id, me, inv.role)
  on conflict (team_id, user_id) do nothing;
  delete from pagewright.team_invites i where i.id = inv.id;
  return jsonb_build_object('team_id', tm.id, 'handle', tm.handle, 'name', tm.name, 'role', inv.role);
end;
$$;

create or replace function pagewright.decline_invite(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  delete from pagewright.team_invites i
   where i.id = p_id and i.invitee = auth.uid();
end;
$$;

create or replace function pagewright.set_member_role(t uuid, p_user uuid, member_role text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if pagewright.team_owner(t) is distinct from auth.uid() then
    raise exception 'Only the team owner can change roles.' using errcode = '42501';
  end if;
  if member_role not in ('editor', 'viewer') then
    raise exception 'Choose editor or viewer.' using errcode = 'P0001', hint = 'pagewright_team';
  end if;
  update pagewright.team_members m set role = member_role
   where m.team_id = t and m.user_id = p_user and m.role <> 'owner';
end;
$$;

create or replace function pagewright.remove_member(t uuid, p_user uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if pagewright.team_owner(t) is distinct from auth.uid() then
    raise exception 'Only the team owner can remove members.' using errcode = '42501';
  end if;
  delete from pagewright.team_members m where m.team_id = t and m.user_id = p_user and m.role <> 'owner';
end;
$$;

create or replace function pagewright.leave_team(t uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  delete from pagewright.team_members m where m.team_id = t and m.user_id = auth.uid() and m.role <> 'owner';
end;
$$;

-- Books go back to being personal books of the owner; members, invites and the team are removed.
create or replace function pagewright.dissolve_team(t uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if pagewright.team_owner(t) is distinct from auth.uid() then
    raise exception 'Only the team owner can dissolve the team.' using errcode = '42501';
  end if;
  update pagewright.publications p set team_id = null where p.team_id = t;
  delete from pagewright.teams tt where tt.id = t;
end;
$$;

create or replace function pagewright.move_pub_to_team(pub uuid, t uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  p record;
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if pagewright.team_owner(t) is distinct from me then
    raise exception 'Only the team owner can move a book into the team.' using errcode = '42501';
  end if;
  if not pagewright.team_active(t) then
    raise exception 'Your team is paused because the account is not on the Team plan.' using errcode = 'P0001', hint = 'pagewright_team_plan';
  end if;
  select pb.owner, pb.team_id, pb.price_cents into p from pagewright.publications pb where pb.id = pub;
  if not found or p.owner <> me then
    raise exception 'That book is not yours.' using errcode = '42501';
  end if;
  if p.team_id is not null then return; end if;
  if p.price_cents is not null
     or exists (select 1 from pagewright.purchases pu where pu.publication_id = pub) then
    raise exception 'A book with a price or buyers cannot join a team. Team books cannot be sold yet.'
      using errcode = 'P0001', hint = 'pagewright_sale';
  end if;
  update pagewright.publications pb set team_id = t where pb.id = pub;
end;
$$;

create or replace function pagewright.move_pub_out_of_team(pub uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  tid uuid;
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  select pb.team_id into tid from pagewright.publications pb where pb.id = pub and pb.owner = me;
  if tid is null then return; end if;
  if pagewright.team_owner(tid) is distinct from me then
    raise exception 'Only the team owner can move a book out of the team.' using errcode = '42501';
  end if;
  update pagewright.publications pb set team_id = null where pb.id = pub;
end;
$$;

-- The public team page: the team and the ids of its public, published books. Null unless the
-- team exists and its owner is on the Team plan right now. The browser loads the books itself.
create or replace function pagewright.team_profile(p_handle text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  tm pagewright.teams;
begin
  select * into tm from pagewright.teams t where t.handle = lower(coalesce(p_handle, ''));
  if not found or not pagewright.team_active(tm.id) then return null; end if;
  return jsonb_build_object(
    'team', jsonb_build_object('id', tm.id, 'handle', tm.handle, 'name', tm.name, 'bio', tm.bio),
    'pubs', coalesce((
      select jsonb_agg(x.id order by x.created_at desc)
        from (select p.id, p.created_at from pagewright.publications p
               where p.team_id = tm.id and p.status = 'published' and p.visibility = 'public'
               order by p.created_at desc limit 200) x), '[]'::jsonb));
end;
$$;

-- Everything the browser needs about the caller's teams, whatever the role.
create or replace function pagewright.my_team_roles()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'team_id', t.id, 'handle', t.handle, 'name', t.name, 'bio', t.bio, 'role', tm.role,
           'owner', t.owner, 'seat_limit', t.seat_limit,
           'seats_used', (select count(*) from pagewright.team_members m where m.team_id = t.id)
                       + (select count(*) from pagewright.team_invites i where i.team_id = t.id and i.expires_at > now()),
           'active', (o.plan = 'team'))
         order by t.created_at), '[]'::jsonb)
    from pagewright.team_members tm
    join pagewright.teams t on t.id = tm.team_id
    join pagewright.profiles o on o.id = t.owner
   where tm.user_id = auth.uid();
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'pagewright.create_team(text, text)',
    'pagewright.update_team(text, text, text)',
    'pagewright.invite_member(text, text)',
    'pagewright.cancel_invite(uuid)',
    'pagewright.my_invites()',
    'pagewright.accept_invite(uuid)',
    'pagewright.decline_invite(uuid)',
    'pagewright.set_member_role(uuid, uuid, text)',
    'pagewright.remove_member(uuid, uuid)',
    'pagewright.leave_team(uuid)',
    'pagewright.dissolve_team(uuid)',
    'pagewright.move_pub_to_team(uuid, uuid)',
    'pagewright.move_pub_out_of_team(uuid)',
    'pagewright.my_team_roles()'
  ] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

-- team_profile() is the public team page, so anonymous visitors may call it.
revoke all on function pagewright.team_profile(text) from public;
grant execute on function pagewright.team_profile(text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Account deletion (replaces the 0016 functions; every 0016 rule is kept)
-- ---------------------------------------------------------------------------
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
  others integer;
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

  -- Other people on a team the caller owns.
  select count(*) into others
    from pagewright.team_members m
    join pagewright.teams t on t.id = m.team_id
   where t.owner = me and m.user_id <> me;

  return jsonb_build_object(
    'subscription_status', sub_status,
    'has_running_subscription', sub_status is not null,
    'books_with_buyers', buyer_pubs,
    'purchases_of_my_books', buyer_rows,
    'seller_connected', seller,
    'team_members_other', others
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
  if coalesce((b ->> 'team_members_other')::integer, 0) > 0 then
    raise exception 'Your team still has other members. Remove them or dissolve the team under Dashboard, Team first.'
      using errcode = 'P0001', hint = 'pagewright_delete_team';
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

  -- Team: invitations the user sent or got, their membership in other teams, then their own
  -- (empty) team. Books they only created for someone else's team stay with that team.
  delete from pagewright.team_invites i
   where i.invitee = me or i.invited_by = me
      or i.team_id in (select t.id from pagewright.teams t where t.owner = me);
  get diagnostics n = row_count; counts := counts || jsonb_build_object('team_invites', n);

  delete from pagewright.team_members m
   where m.user_id = me
      or m.team_id in (select t.id from pagewright.teams t where t.owner = me);
  get diagnostics n = row_count; counts := counts || jsonb_build_object('team_members', n);

  delete from pagewright.teams t where t.owner = me;
  get diagnostics n = row_count; counts := counts || jsonb_build_object('teams', n);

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
