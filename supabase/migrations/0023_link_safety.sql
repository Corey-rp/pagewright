-- Pagewright 0023: link safety.
--
-- Run after 0022_paid_features.sql, in the SQL Editor of the project that holds the "pagewright"
-- schema. Safe to run more than once. Changes nothing outside the "pagewright" schema.
--
-- Web links that publishers add (on pages, on the back cover, the website on their profile) are
-- looked up in Google's Web Risk lists by the Edge Function pw-links: when they are added, and again
-- when a reader opens one and the last answer is out of date. This file keeps the answers, limits
-- how many lookups a day can cost, refuses links known to be unsafe, and takes readers' reports.
--
-- For the owner of the site, in the SQL Editor:
--   select * from pagewright.link_report_list;             what readers reported, newest first
--   select pagewright.block_site('example.com');           nobody can open links to it any more
--   select pagewright.unblock_site('example.com');         undo

-- ---------------------------------------------------------------------------
-- Tables. No direct access for anyone; the functions below are the only way in.
-- ---------------------------------------------------------------------------
create table if not exists pagewright.link_checks (
  url        text primary key check (char_length(url) <= 500),
  bad        boolean not null,
  threats    text[] not null default '{}',
  checked_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create table if not exists pagewright.link_blocks (
  host       text primary key check (host = lower(host) and host <> ''),
  created_at timestamptz not null default now()
);
create table if not exists pagewright.link_check_days (
  day date not null,
  who text not null,
  n   integer not null default 0,
  primary key (day, who)
);
create table if not exists pagewright.link_reports (
  id             bigint generated always as identity primary key,
  url            text not null check (char_length(url) <= 500),
  publication_id uuid references pagewright.publications (id) on delete set null,
  owner          uuid references pagewright.profiles (id) on delete set null,
  reason         text not null check (reason in ('scam', 'virus', 'adult', 'other')),
  who            text not null,
  day            date not null default ((now() at time zone 'utc')::date),
  created_at     timestamptz not null default now(),
  unique (day, who, url)
);
create index if not exists link_reports_created_idx on pagewright.link_reports (created_at);

revoke all on pagewright.link_checks, pagewright.link_blocks, pagewright.link_check_days, pagewright.link_reports
  from public, anon, authenticated;
alter table pagewright.link_checks enable row level security;
alter table pagewright.link_blocks enable row level security;
alter table pagewright.link_check_days enable row level security;
alter table pagewright.link_reports enable row level security;

-- ---------------------------------------------------------------------------
-- Which site a link leads to. Browsers read "\" as "/", so it ends the host here as well.
-- ---------------------------------------------------------------------------
create or replace function pagewright.link_host(link_url text)
returns text
language sql
immutable
set search_path = ''
as $$
  select rtrim(lower(substring(link_url from '^[Hh][Tt][Tt][Pp][Ss]?://(?:[^/\\?#]*@)?([^/\\?#:@]+)')), '.');
$$;

create or replace function pagewright.host_blocked(h text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from pagewright.link_blocks b
     where rtrim(lower(h), '.') = b.host or right(rtrim(lower(h), '.'), char_length(b.host) + 1) = '.' || b.host);
$$;

create or replace function pagewright.link_is_bad(link_url text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(pagewright.host_blocked(pagewright.link_host(link_url)), false)
      or exists (select 1 from pagewright.link_checks c where c.url = link_url and c.bad and c.expires_at > now());
$$;
revoke all on function pagewright.link_host(text) from public, anon, authenticated;
revoke all on function pagewright.host_blocked(text) from public, anon, authenticated;
revoke all on function pagewright.link_is_bad(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Is this link shown to a visitor who is not signed in? On a page or back cover of a book they can
-- open, or the website on a profile. Otherwise the check could be used to look up anything, or to
-- find out what is inside a private or locked book.
-- ---------------------------------------------------------------------------
create or replace function pagewright.link_shown(link_url text, pub_id uuid, owner_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from pagewright.publications p
      join pagewright.profiles pr on pr.id = p.owner
     where p.id = pub_id and p.status = 'published' and p.visibility <> 'private'
       and (p.visibility <> 'password' or p.id = pagewright.unlocked_pub())
       and (pr.brand_back_url = link_url
            or pr.socials ->> 'website' = link_url
            or exists (select 1 from pagewright.pages pg
                        where pg.publication_id = p.id
                          and pg.links @> jsonb_build_array(jsonb_build_object('url', link_url))))
  ) or exists (
    select 1 from pagewright.profiles pr where pr.id = owner_id and pr.socials ->> 'website' = link_url
  );
$$;
revoke all on function pagewright.link_shown(text, uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- link_lookup(): called by pw-links. For each { url, host } answers 'ok', 'bad' (on Google's list),
-- 'blocked' (by the owner of the site), 'unknown', or 'check' when Google has to be asked. Each 'check' is counted first. Limits per day: 300 for one
-- account, 2,000 for visitors together, 3,000 in total, which stays under the 100,000 a month that
-- Google does not charge for.
-- ---------------------------------------------------------------------------
create or replace function pagewright.link_lookup(secret text, uid uuid, items jsonb, pub_id uuid default null, owner_id uuid default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  today date := (now() at time zone 'utc')::date;
  payer text := coalesce(uid::text, 'visitors');
  most integer := case when uid is null then 2000 else 300 end;
  a jsonb;
  u text;
  c record;
  n_payer integer;
  n_all integer;
  state text;
  result jsonb := '[]'::jsonb;
begin
  if not pagewright.functions_secret_ok(secret) then raise exception 'Not allowed.' using errcode = '42501'; end if;
  if jsonb_typeof(items) <> 'array' or jsonb_array_length(items) > 50 then
    raise exception 'Too many links at once.' using errcode = '22023';
  end if;
  for a in select * from jsonb_array_elements(items) loop
    u := a ->> 'url';
    continue when u is null or char_length(u) > 500;
    if uid is null and not pagewright.link_shown(u, pub_id, owner_id) then
      state := 'unknown';
    elsif coalesce(pagewright.host_blocked(a ->> 'host') or pagewright.host_blocked(pagewright.link_host(u)), false) then
      state := 'blocked';
    else
      select k.bad into c from pagewright.link_checks k where k.url = u and k.expires_at > now();
      if found then
        state := case when c.bad then 'bad' else 'ok' end;
      else
        state := 'unknown';
        select d.n into n_payer from pagewright.link_check_days d where d.day = today and d.who = payer;
        select d.n into n_all from pagewright.link_check_days d where d.day = today and d.who = '*';
        if coalesce(n_payer, 0) < most and coalesce(n_all, 0) < 3000 then
          insert into pagewright.link_check_days as d (day, who, n) values (today, payer, 1)
            on conflict (day, who) do update set n = d.n + 1 returning d.n into n_payer;
          insert into pagewright.link_check_days as d (day, who, n) values (today, '*', 1)
            on conflict (day, who) do update set n = d.n + 1 returning d.n into n_all;
          if n_payer <= most and n_all <= 3000 then state := 'check'; end if;
        end if;
      end if;
    end if;
    result := result || jsonb_build_object('url', u, 'state', state);
  end loop;
  return result;
end;
$$;
revoke all on function pagewright.link_lookup(text, uuid, jsonb, uuid, uuid) from public;
grant execute on function pagewright.link_lookup(text, uuid, jsonb, uuid, uuid) to anon, authenticated;

-- link_save(): keeps Google's answers. A match is kept until the time Google gives with it, as its
-- rules require; no match is good for one day.
create or replace function pagewright.link_save(secret text, items jsonb)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not pagewright.functions_secret_ok(secret) then raise exception 'Not allowed.' using errcode = '42501'; end if;
  insert into pagewright.link_checks as k (url, bad, threats, checked_at, expires_at)
  select distinct on (x.url) x.url, x.bad, coalesce(x.threats, '{}'), now(),
         case when x.bad then coalesce(x.expires, now() + interval '5 minutes') else now() + interval '1 day' end
    from jsonb_to_recordset(items) as x (url text, bad boolean, threats text[], expires timestamptz)
   where x.url is not null and char_length(x.url) <= 500 and x.bad is not null
   order by x.url, x.bad desc
  on conflict (url) do update
    set bad = excluded.bad, threats = excluded.threats, checked_at = excluded.checked_at, expires_at = excluded.expires_at;
  delete from pagewright.link_checks where expires_at < now() - interval '30 days';
  delete from pagewright.link_check_days where day < (now() at time zone 'utc')::date - 7;
end;
$$;
revoke all on function pagewright.link_save(text, jsonb) from public;
grant execute on function pagewright.link_save(text, jsonb) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Links known to be unsafe cannot be added. Saving an edit writes every page of the book again: links
-- the book already had stay (nobody can open them while they are blocked, and they work again once
-- they are cleared), and a new one is left out without stopping the rest of someone's work.
-- ---------------------------------------------------------------------------
create or replace function pagewright.refuse_bad_page_links()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if jsonb_typeof(new.links) is distinct from 'array' or jsonb_array_length(new.links) = 0 then return new; end if;
  if tg_op = 'INSERT' then
    new.links := coalesce((
      select jsonb_agg(a order by i) from jsonb_array_elements(new.links) with ordinality as t (a, i)
       where not (a ? 'url' and pagewright.link_is_bad(a ->> 'url')
                  and not exists (select 1 from pagewright.pages p2
                                   where p2.publication_id = new.publication_id
                                     and p2.links @> jsonb_build_array(jsonb_build_object('url', a ->> 'url'))))), '[]'::jsonb);
  elsif exists (
    select 1 from jsonb_array_elements(new.links) a
     where a ? 'url'
       and not old.links @> jsonb_build_array(jsonb_build_object('url', a ->> 'url'))
       and pagewright.link_is_bad(a ->> 'url')
  ) then
    raise exception 'That link may be unsafe, so it cannot be added.' using errcode = 'P0001', hint = 'pagewright_link';
  end if;
  return new;
end;
$$;
revoke all on function pagewright.refuse_bad_page_links() from public;
drop trigger if exists pages_refuse_bad_links on pagewright.pages;
create trigger pages_refuse_bad_links
  before insert or update of links on pagewright.pages
  for each row execute function pagewright.refuse_bad_page_links();

create or replace function pagewright.refuse_bad_profile_links()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (new.brand_back_url is distinct from old.brand_back_url and pagewright.link_is_bad(new.brand_back_url))
     or (new.socials ->> 'website' is distinct from old.socials ->> 'website' and pagewright.link_is_bad(new.socials ->> 'website')) then
    raise exception 'That link may be unsafe, so it cannot be added.' using errcode = 'P0001', hint = 'pagewright_link';
  end if;
  return new;
end;
$$;
revoke all on function pagewright.refuse_bad_profile_links() from public;
drop trigger if exists profiles_refuse_bad_links on pagewright.profiles;
create trigger profiles_refuse_bad_links
  before update of brand_back_url, socials on pagewright.profiles
  for each row execute function pagewright.refuse_bad_profile_links();

-- ---------------------------------------------------------------------------
-- Reports from readers, signed in or not. A report changes nothing by itself, or a competitor could
-- switch off someone's links; the site owner decides. The network address is only used, scrambled
-- with the date and a secret, to count one report per person, link and day.
-- ---------------------------------------------------------------------------
create or replace function pagewright.report_link(link_url text, why text, pub_id uuid default null, owner_id uuid default null)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  today date := (now() at time zone 'utc')::date;
  visitor text;
begin
  if link_url is null or char_length(link_url) > 500 or why is null or why not in ('scam', 'virus', 'adult', 'other')
     or not pagewright.link_shown(link_url, pub_id, owner_id) then
    return false;
  end if;
  select encode(sha256(convert_to(pagewright.visitor_net() || today::text || s.value, 'UTF8')), 'hex')
    into visitor from pagewright.app_secrets s where s.name = 'functions';
  if visitor is null
     or (select count(*) from pagewright.link_reports r where r.day = today and r.who = visitor) >= 20
     or (select count(*) from pagewright.link_reports r where r.day = today) >= 2000 then
    return false;
  end if;
  delete from pagewright.link_reports where created_at < now() - interval '180 days';
  insert into pagewright.link_reports (url, publication_id, owner, reason, who)
  values (link_url, (select p.id from pagewright.publications p where p.id = report_link.pub_id),
          coalesce((select p.owner from pagewright.publications p where p.id = report_link.pub_id),
                   (select pr.id from pagewright.profiles pr where pr.id = owner_id)), why, visitor)
  on conflict do nothing;
  return true;
end;
$$;
revoke all on function pagewright.report_link(text, text, uuid, uuid) from public;
grant execute on function pagewright.report_link(text, text, uuid, uuid) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- For the site owner, in the SQL Editor only
-- ---------------------------------------------------------------------------
create or replace view pagewright.link_report_list with (security_invoker = true) as
  select r.url, count(*) as reports, string_agg(distinct r.reason, ', ') as reasons, max(r.created_at) as latest,
         string_agg(distinct p.title, ', ') as publications, string_agg(distinct pr.handle, ', ') as publishers,
         pagewright.link_is_bad(r.url) as blocked
    from pagewright.link_reports r
    left join pagewright.publications p on p.id = r.publication_id
    left join pagewright.profiles pr on pr.id = r.owner
   group by r.url
   order by max(r.created_at) desc;
revoke all on pagewright.link_report_list from public, anon, authenticated;

create or replace function pagewright.block_site(site text)
returns text
language plpgsql
set search_path = ''
as $$
declare
  h text := coalesce(pagewright.link_host(site), rtrim(lower(btrim(site)), '.'));
begin
  if h !~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$' then raise exception 'Give a site such as example.com'; end if;
  insert into pagewright.link_blocks (host) values (h) on conflict do nothing;
  return 'Blocked: ' || h || ' and everything under it';
end;
$$;
create or replace function pagewright.unblock_site(site text)
returns text
language plpgsql
set search_path = ''
as $$
declare
  h text := coalesce(pagewright.link_host(site), rtrim(lower(btrim(site)), '.'));
begin
  delete from pagewright.link_blocks where host = h;
  return case when found then 'Unblocked: ' || h else 'Not on the list: ' || h end;
end;
$$;
revoke all on function pagewright.block_site(text) from public, anon, authenticated;
revoke all on function pagewright.unblock_site(text) from public, anon, authenticated;

notify pgrst, 'reload schema';
