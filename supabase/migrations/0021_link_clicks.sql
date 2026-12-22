-- Pagewright 0021: link clicks in the statistics.
--
-- Run after 0020_book_passwords.sql, in the SQL Editor of the project that holds the "pagewright"
-- schema. Safe to run more than once. Changes nothing outside the "pagewright" schema.
--
-- When a reader opens a web or email link on a page, the reader sends it with record_click(). It is
-- kept with that visit's reading session (0008): one row per visit, page and link, so a reader who
-- clicks twice counts once. Nothing about the person is stored. Page jumps are not counted.
-- Publishers on Pro and Team get the totals of one publication through link_stats().

create table if not exists pagewright.link_clicks (
  session_id     uuid not null references pagewright.reading_sessions (id) on delete cascade,
  publication_id uuid not null references pagewright.publications (id) on delete cascade,
  day            date not null default ((now() at time zone 'utc')::date),
  page           integer not null,
  url            text not null check (char_length(url) <= 500),
  primary key (session_id, page, url)
);
create index if not exists link_clicks_pub_day_idx on pagewright.link_clicks (publication_id, day);
create index if not exists link_clicks_day_idx on pagewright.link_clicks (day);

-- No direct access for anyone; the two functions below are the only way in.
revoke all on pagewright.link_clicks from public, anon, authenticated;
alter table pagewright.link_clicks enable row level security;

-- ---------------------------------------------------------------------------
-- record_click(): called by the reader (signed in or not). Saves the visit first, so a click in
-- the first seconds has a session to belong to. record_reading() decides which visits count: not
-- the publisher's or the team's own, no private books, a password book only with its key, and
-- the daily caps.
-- ---------------------------------------------------------------------------
create or replace function pagewright.record_click(
  sid uuid, pub_id uuid, read_pages integer[], on_page integer, link_url text,
  secs integer default 0, is_embed boolean default false
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  today date := (now() at time zone 'utc')::date;
begin
  if sid is null or pub_id is null or on_page is null or link_url is null or char_length(link_url) > 500 then return; end if;
  perform pagewright.record_reading(sid, pub_id, read_pages, secs, is_embed);
  if not exists (
    select 1 from pagewright.reading_sessions r
      join pagewright.publications p on p.id = r.publication_id
     where r.id = sid and r.publication_id = record_click.pub_id
       and r.created_at > now() - interval '1 day'
       and p.status = 'published' and p.visibility <> 'private'
       and (p.visibility <> 'password' or p.id = pagewright.unlocked_pub())
  ) then return; end if;
  -- Only links that are on that page now, so nobody can write their own text into the statistics.
  -- A page's number is its place in the order: idx has gaps and high values after pages are edited.
  if not exists (
    select 1
      from (select pg.links, row_number() over (order by pg.idx) as n
              from pagewright.pages pg where pg.publication_id = record_click.pub_id) o,
           jsonb_array_elements(o.links) a
     where o.n = on_page and a ->> 'url' = link_url
  ) then return; end if;
  -- Caps, as for reading sessions: per visit, per publication and across the site.
  if (select count(*) from pagewright.link_clicks c where c.session_id = sid) >= 200
     or (select count(*) from pagewright.link_clicks c where c.publication_id = record_click.pub_id and c.day = today) >= 20000
     or (select count(*) from pagewright.link_clicks c where c.day = today) >= 100000 then
    return;
  end if;
  insert into pagewright.link_clicks (session_id, publication_id, page, url)
  values (sid, pub_id, on_page, link_url)
  on conflict do nothing;
end;
$$;
revoke all on function pagewright.record_click(uuid, uuid, integer[], integer, text, integer, boolean) from public;
grant execute on function pagewright.record_click(uuid, uuid, integer[], integer, text, integer, boolean) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- link_stats(): link clicks of one publication, for its publisher (Pro or Team) or, for a team
-- book, everyone in the team. `clicked` counts readers who opened any link; `links` counts
-- readers per page and link. The period is the same as in get_stats() and team_stats().
-- ---------------------------------------------------------------------------
create or replace function pagewright.link_stats(pub_id uuid, days integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  pub record;
  owner_plan text;
  since date;
  result jsonb;
begin
  if uid is null then
    raise exception 'Sign in to see statistics.' using errcode = '42501';
  end if;
  select p.owner, p.team_id into pub from pagewright.publications p where p.id = link_stats.pub_id;
  if found and pub.team_id is not null and pagewright.team_active(pub.team_id) then
    if not (pub.team_id = any (pagewright.my_teams('viewer'))) then
      raise exception 'That publication is not yours.' using errcode = '42501';
    end if;
  elsif found and pub.owner = uid then
    select pr.plan into owner_plan from pagewright.profiles pr where pr.id = uid;
    if coalesce(owner_plan, 'free') not in ('pro', 'team') then
      raise exception 'Link clicks come with the Pro plan.' using errcode = 'P0001', hint = 'pagewright_plan';
    end if;
  else
    raise exception 'That publication is not yours.' using errcode = '42501';
  end if;

  since := (now() at time zone 'utc')::date - (least(greatest(coalesce(days, 30), 1), 3650) - 1);
  with s as (
    select c.session_id, c.page, c.url
      from pagewright.link_clicks c
      join pagewright.reading_sessions r on r.id = c.session_id
     where c.publication_id = link_stats.pub_id and r.day >= since
  )
  select jsonb_build_object(
    'clicked', (select count(distinct session_id) from s),
    'links', coalesce((
      select jsonb_agg(jsonb_build_object('page', page, 'url', url, 'readers', n) order by n desc, page, url)
        from (select page, url, count(*) as n from s group by page, url order by n desc, page, url limit 200) x), '[]'::jsonb)
  ) into result;
  return result;
end;
$$;
revoke all on function pagewright.link_stats(uuid, integer) from public, anon;
grant execute on function pagewright.link_stats(uuid, integer) to authenticated;

notify pgrst, 'reload schema';
