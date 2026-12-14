-- Pagewright 0008: reader statistics.
--
-- Run after 0007_plans.sql, in the SQL Editor of the project that holds the "pagewright"
-- schema. Safe to run more than once. Changes nothing outside the "pagewright" schema.
--
-- Each visit to a reader is one "reading session": which pages were shown, the furthest page,
-- and the time spent. The reader sends it with record_reading() a few times during the visit.
-- Nobody can read the table directly; publishers get totals for their own publications
-- through get_stats(), limited by plan:
--   free     no history (the view counter on each publication stays)
--   starter  the last 30 days: readers per day, per publication
--   pro/team all time, plus readers for every page and where readers stop
-- Sessions of private publications and of the publisher's own visits are not recorded.
-- Nothing personal is stored: no account, IP address or browser details.

create table if not exists pagewright.reading_sessions (
  id             uuid primary key,
  publication_id uuid not null references pagewright.publications (id) on delete cascade,
  day            date not null default ((now() at time zone 'utc')::date),
  pages          smallint[] not null default '{}',
  last_page      smallint not null default 1,
  seconds        integer not null default 0,
  embed          boolean not null default false,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create index if not exists reading_sessions_pub_day_idx
  on pagewright.reading_sessions (publication_id, day);
create index if not exists reading_sessions_day_idx
  on pagewright.reading_sessions (day);

-- No direct access for anyone; the two functions below are the only way in.
revoke all on pagewright.reading_sessions from public, anon, authenticated;
alter table pagewright.reading_sessions enable row level security;

-- ---------------------------------------------------------------------------
-- record_reading(): called by the reader (signed in or not)
-- ---------------------------------------------------------------------------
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
  select p.owner, p.page_count, p.status, p.visibility into pub
    from pagewright.publications p where p.id = pub_id;
  if not found or pub.status <> 'published' or pub.visibility = 'private' then return; end if;
  if pub.owner = auth.uid() then return; end if;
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

-- ---------------------------------------------------------------------------
-- get_stats(): totals for the signed-in publisher (all their publications, or one)
-- ---------------------------------------------------------------------------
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

notify pgrst, 'reload schema';
