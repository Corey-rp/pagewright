-- Pagewright 0020: password-protected publications (Pro and Team).
-- Run once in the Supabase SQL Editor of the Pagewright project, after 0019. Safe to run again.
-- If you ever run 0006, 0007 or 0017 again, run this file again afterwards (they hold the older
-- versions of the visibility rules).
--
-- What this touches outside the "pagewright" schema: the pgcrypto extension (already on in every
-- Supabase project) and one storage policy, "pagewright_password_select", which checks
-- bucket_id = 'pagewright-private'.
--
-- How it works:
--   * visibility gets a fourth value, 'password'. Such a book is not listed anywhere, and its
--     files live in the locked bucket like a private book's.
--   * The password is stored scrambled (bcrypt) in book_locks, which nobody can read.
--   * unlock_book(id, password) checks it and hands out the book's key, a long random value. The
--     reader's browser sends that key in the "x-pw-key" header next to "x-pw-pub" (0006), and the
--     policies below open the book, its pages, text, comments and files for that key only.
--   * A new password makes a new key, so everyone who had the old one has to unlock again.
--   * Guessing is limited per visitor and per book.

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------------
-- The new visibility value, and the plan it needs
-- ---------------------------------------------------------------------------
alter table pagewright.publications drop constraint if exists publications_visibility_check;
alter table pagewright.publications
  add constraint publications_visibility_check check (visibility in ('public', 'unlisted', 'password', 'private'));

create or replace function pagewright.check_visibility_plan()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner_plan text;
begin
  if new.visibility = 'public'
     or (tg_op = 'UPDATE' and new.visibility is not distinct from old.visibility) then
    return new;
  end if;
  select pr.plan into owner_plan from pagewright.profiles pr where pr.id = new.owner;
  if new.visibility = 'unlisted' and coalesce(owner_plan, 'free') not in ('starter', 'pro', 'team') then
    raise exception 'Unlisted publications come with the Starter plan.'
      using errcode = 'P0001', hint = 'pagewright_plan';
  end if;
  if new.visibility = 'private' and coalesce(owner_plan, 'free') not in ('pro', 'team') then
    raise exception 'Private publications come with the Pro plan.'
      using errcode = 'P0001', hint = 'pagewright_plan';
  end if;
  if new.visibility = 'password' and coalesce(owner_plan, 'free') not in ('pro', 'team') then
    raise exception 'Password-protected publications come with the Pro plan.'
      using errcode = 'P0001', hint = 'pagewright_plan';
  end if;
  return new;
end;
$$;
revoke all on function pagewright.check_visibility_plan() from public;

-- ---------------------------------------------------------------------------
-- Passwords, and recent wrong tries. No access through the API at all: only the functions below.
-- ---------------------------------------------------------------------------
create table if not exists pagewright.book_locks (
  publication_id uuid primary key references pagewright.publications (id) on delete cascade,
  hash           text not null,
  key            text not null check (key ~ '^[0-9a-f]{64}$'),
  updated_at     timestamptz not null default now()
);
alter table pagewright.book_locks enable row level security;
revoke all on pagewright.book_locks from public, anon, authenticated;

-- "who" is a one-way code of the visitor's network address mixed with the book's key, or '*' for
-- everyone together. Rows are dropped after a day.
create table if not exists pagewright.unlock_tries (
  publication_id uuid not null references pagewright.publications (id) on delete cascade,
  who            text not null,
  slot           timestamptz not null,
  n              integer not null default 0,
  primary key (publication_id, who, slot)
);
alter table pagewright.unlock_tries enable row level security;
revoke all on pagewright.unlock_tries from public, anon, authenticated;

-- The form a password is compared in: no spaces around it, accents written one way.
create or replace function pagewright.tidy_password(p text)
returns text
language sql
immutable
set search_path = ''
as $$ select normalize(btrim(coalesce(p, ''), E' \t\r\n'), NFC); $$;
revoke all on function pagewright.tidy_password(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Setting a password: the publisher, or an editor of the book's team
-- ---------------------------------------------------------------------------
create or replace function pagewright.set_book_password(pub_id uuid, new_password text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  p record;
  pass text := pagewright.tidy_password(new_password);
begin
  select id, owner, team_id, visibility, price_cents into p from pagewright.publications where id = pub_id;
  if not found or auth.uid() is null
     or not (p.owner = auth.uid() or (p.team_id is not null and p.team_id = any (pagewright.my_teams('editor')))) then
    raise exception 'Only the publisher or a team editor can set the password.' using errcode = '42501';
  end if;
  if p.price_cents is not null then
    raise exception 'Publications for sale must be public.' using errcode = 'P0001', hint = 'pagewright_sale';
  end if;
  -- A book that already has a password keeps working after a downgrade, and it can be changed.
  if p.visibility <> 'password' and not exists (
       select 1 from pagewright.profiles pr where pr.id = p.owner and pr.plan in ('pro', 'team')) then
    raise exception 'Password-protected publications come with the Pro plan.' using errcode = 'P0001', hint = 'pagewright_plan';
  end if;
  if char_length(pass) < 8 then
    raise exception 'The password needs at least 8 characters.' using errcode = 'P0001', hint = 'pagewright_password';
  end if;
  -- bcrypt ignores everything after 72 bytes.
  if octet_length(pass) > 72 then
    raise exception 'The password is too long.' using errcode = 'P0001', hint = 'pagewright_password';
  end if;
  insert into pagewright.book_locks (publication_id, hash, key, updated_at)
  values (p.id, extensions.crypt(pass, extensions.gen_salt('bf', 10)), encode(extensions.gen_random_bytes(32), 'hex'), now())
  on conflict (publication_id) do update
    set hash = excluded.hash, key = excluded.key, updated_at = now();
  delete from pagewright.unlock_tries where publication_id = p.id;
end;
$$;
revoke all on function pagewright.set_book_password(uuid, text) from public, anon;
grant execute on function pagewright.set_book_password(uuid, text) to authenticated;

-- Another visibility: the old password and key are gone for good.
create or replace function pagewright.drop_book_lock()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from pagewright.book_locks where publication_id = new.id;
  delete from pagewright.unlock_tries where publication_id = new.id;
  return null;
end;
$$;
revoke all on function pagewright.drop_book_lock() from public;
drop trigger if exists publications_drop_lock on pagewright.publications;
create trigger publications_drop_lock
  after update of visibility on pagewright.publications
  for each row when (old.visibility = 'password' and new.visibility <> 'password')
  execute function pagewright.drop_book_lock();

-- ---------------------------------------------------------------------------
-- What someone with the link sees before unlocking: the title and who published it
-- ---------------------------------------------------------------------------
create or replace function pagewright.locked_book(pub_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('title', p.title, 'publisher', coalesce(t.name, nullif(pr.display_name, ''), pr.handle))
    from pagewright.publications p
    join pagewright.profiles pr on pr.id = p.owner
    left join pagewright.teams t on t.id = p.team_id
   where p.id = pub_id and p.visibility = 'password' and p.status = 'published';
$$;
revoke all on function pagewright.locked_book(uuid) from public;
grant execute on function pagewright.locked_book(uuid) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Who is trying: the network address, or for IPv6 its first 56 bits. One home connection often
-- owns every address behind those and could use a new one for every try.
-- ---------------------------------------------------------------------------
create or replace function pagewright.visitor_net()
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  h json;
  raw text;
  ip inet;
begin
  h := current_setting('request.headers', true)::json;
  raw := btrim(coalesce(h ->> 'cf-connecting-ip', split_part(h ->> 'x-forwarded-for', ',', 1), ''));
  begin
    ip := raw::inet;
    if family(ip) = 6 and not ip <<= inet '::ffff:0:0/96' then return network(set_masklen(ip, 56))::text; end if;
    return host(ip);
  exception when others then
    return raw;
  end;
exception when others then
  return '';
end;
$$;
revoke all on function pagewright.visitor_net() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Unlocking. Answers { ok, key } or { ok: false, wait: minutes or null }. It never raises for a
-- wrong password: an error would undo the count of tries.
-- ---------------------------------------------------------------------------
create or replace function pagewright.unlock_book(pub_id uuid, password text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  l record;
  visitor text;
  quarter timestamptz := date_bin('15 minutes', now(), timestamptz '2026-01-01 00:00+00');
  hour timestamptz := date_bin('1 hour', now(), timestamptz '2026-01-01 00:00+00');
  mine integer;
  everyone integer;
  pass text := pagewright.tidy_password(password);
begin
  select k.hash, k.key into l
    from pagewright.publications p join pagewright.book_locks k on k.publication_id = p.id
   where p.id = pub_id and p.visibility = 'password' and p.status = 'published';
  if not found or pass = '' or octet_length(pass) > 72 then
    return jsonb_build_object('ok', false, 'wait', null);
  end if;

  visitor := encode(sha256(convert_to(pagewright.visitor_net() || l.key, 'UTF8')), 'hex');

  -- Every try is counted before it is checked, so many at once cannot slip through; a right one
  -- is taken off again. 10 wrong tries per visitor in 15 minutes, 500 per book in an hour.
  delete from pagewright.unlock_tries where publication_id = pub_id and slot < now() - interval '1 day';
  insert into pagewright.unlock_tries as t (publication_id, who, slot, n) values (pub_id, visitor, quarter, 1)
    on conflict (publication_id, who, slot) do update set n = t.n + 1 returning n into mine;
  if mine > 10 then
    return jsonb_build_object('ok', false, 'wait', greatest(1, ceil(extract(epoch from quarter + interval '15 minutes' - now()) / 60))::integer);
  end if;
  insert into pagewright.unlock_tries as t (publication_id, who, slot, n) values (pub_id, '*', hour, 1)
    on conflict (publication_id, who, slot) do update set n = t.n + 1 returning n into everyone;
  if everyone > 500 then
    return jsonb_build_object('ok', false, 'wait', greatest(1, ceil(extract(epoch from hour + interval '1 hour' - now()) / 60))::integer);
  end if;

  if extensions.crypt(pass, l.hash) <> l.hash then
    return jsonb_build_object('ok', false, 'wait', null);
  end if;
  update pagewright.unlock_tries set n = n - 1
   where publication_id = pub_id and ((who = visitor and slot = quarter) or (who = '*' and slot = hour));
  return jsonb_build_object('ok', true, 'key', l.key);
end;
$$;
revoke all on function pagewright.unlock_book(uuid, text) from public;
grant execute on function pagewright.unlock_book(uuid, text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- The book this request has the right key for, or null
-- ---------------------------------------------------------------------------
create or replace function pagewright.unlocked_pub()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  k text;
begin
  k := current_setting('request.headers', true)::json ->> 'x-pw-key';
  if k is null or k !~ '^[0-9a-f]{64}$' then return null; end if;
  return (select l.publication_id
            from pagewright.book_locks l join pagewright.publications p on p.id = l.publication_id
           where l.publication_id = pagewright.requested_pub() and l.key = k
             and p.visibility = 'password' and p.status = 'published');
exception when others then
  return null;
end;
$$;
revoke all on function pagewright.unlocked_pub() from public;
grant execute on function pagewright.unlocked_pub() to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Read policies. These add to the ones of 0006 and 0017, which never match 'password' for a
-- visitor. Page text (0019) follows the book by itself.
-- ---------------------------------------------------------------------------
drop policy if exists "Unlocked publications are readable" on pagewright.publications;
create policy "Unlocked publications are readable"
  on pagewright.publications for select
  to anon, authenticated
  using (id = (select pagewright.unlocked_pub()));

drop policy if exists "Pages of unlocked publications are readable" on pagewright.pages;
create policy "Pages of unlocked publications are readable"
  on pagewright.pages for select
  to anon, authenticated
  using (publication_id = (select pagewright.unlocked_pub()));

drop policy if exists "Comments on unlocked publications are readable" on pagewright.comments;
create policy "Comments on unlocked publications are readable"
  on pagewright.comments for select
  to anon, authenticated
  using (publication_id = (select pagewright.unlocked_pub()));

drop policy if exists "Signed-in users can comment on unlocked publications" on pagewright.comments;
create policy "Signed-in users can comment on unlocked publications"
  on pagewright.comments for insert
  to authenticated
  with check (
    author = (select auth.uid())
    and publication_id = (select pagewright.unlocked_pub())
    and exists (select 1 from pagewright.publications p where p.id = comments.publication_id and p.allow_comments)
  );

-- ---------------------------------------------------------------------------
-- Views and reading statistics of a locked book only count for people who unlocked it.
-- increment_views() is otherwise as in 0006, record_reading() as in 0017.
-- ---------------------------------------------------------------------------
create or replace function pagewright.increment_views(pub_id uuid)
returns bigint
language sql
security definer
set search_path = ''
as $$
  update pagewright.publications
     set views = views + 1
   where id = pub_id
     and status = 'published'
     and visibility <> 'private'
     and (visibility <> 'password' or id = pagewright.unlocked_pub())
  returning views;
$$;
revoke all on function pagewright.increment_views(uuid) from public;
grant execute on function pagewright.increment_views(uuid) to anon, authenticated;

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
  if pub.visibility = 'password' and pub_id is distinct from pagewright.unlocked_pub() then return; end if;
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

-- ---------------------------------------------------------------------------
-- Files: <owner id>/<publication id>/<file> in the locked bucket
-- ---------------------------------------------------------------------------
create or replace function pagewright.can_open_unlocked_object(obj text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  parts text[] := storage.foldername(obj);
  pid uuid := pagewright.unlocked_pub();
begin
  if pid is null or coalesce(array_length(parts, 1), 0) < 2 or parts[2] <> pid::text then return false; end if;
  return exists (select 1 from pagewright.publications p where p.id = pid and p.owner::text = parts[1]);
end;
$$;
revoke all on function pagewright.can_open_unlocked_object(text) from public;
grant execute on function pagewright.can_open_unlocked_object(text) to anon, authenticated;

drop policy if exists "pagewright_password_select" on storage.objects;
create policy "pagewright_password_select"
  on storage.objects for select
  to anon, authenticated
  using (bucket_id = 'pagewright-private' and pagewright.can_open_unlocked_object(name));

notify pgrst, 'reload schema';
