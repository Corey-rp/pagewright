-- Pagewright: initial schema for the Supabase backend.
--
-- Built to live safely inside a Supabase project that also runs another app:
--   * Everything Pagewright owns is in its own schema, "pagewright". Nothing is created in
--     public, and nothing touches auth.* (no triggers or foreign keys on auth.users).
--   * Profiles are created lazily by pagewright.ensure_profile(), which the site calls after
--     sign-in, instead of by a trigger on auth.users.
--   * Files go in a dedicated storage bucket, "pagewright-media". Every storage policy below
--     is named "pagewright_..." and checks bucket_id = 'pagewright-media' in every clause, so
--     it cannot widen access to any other bucket.
--   * supabase/rollback.sql removes all of it again.
--
-- What this creates
--   pagewright.profiles      one row per publisher (display name, unique handle, bio)
--   pagewright.publications  flipbooks (kind 'book') and standalone videos (kind 'video')
--   pagewright.pages         the ordered pages of a publication (an image or a video each)
--   pagewright.ensure_profile()     creates the caller's profile if missing, returns it
--   pagewright.increment_views(id)  adds one view to a published publication
--   storage bucket pagewright-media public read, 50 MB per file
--
-- Security model
--   Anyone (anon) can read published publications, their pages and all profiles.
--   Signed-in users can create publications and only edit or delete their own.
--   Storage uploads are limited to the folder named after the user's id: <auth.uid()>/...
--
-- After running this, add "pagewright" to Project Settings > API (Data API) > Exposed schemas.
-- Safe to run more than once.

create schema if not exists pagewright;

grant usage on schema pagewright to anon, authenticated;

-- ---------------------------------------------------------------------------
-- profiles
-- ---------------------------------------------------------------------------
-- id is the user's auth id (auth.uid()). It is deliberately not a foreign key to auth.users,
-- because a foreign key would add triggers to the shared auth.users table.
create table if not exists pagewright.profiles (
  id           uuid primary key,
  handle       text not null unique
               check (handle ~ '^[a-z0-9_]{3,30}$'),
  display_name text not null default ''
               check (char_length(display_name) <= 80),
  bio          text not null default ''
               check (char_length(bio) <= 280),
  created_at   timestamptz not null default now()
);

comment on column pagewright.profiles.handle is 'Lowercase a-z, 0-9 and underscore, 3 to 30 characters. Used in #/u/<handle>.';

-- ---------------------------------------------------------------------------
-- publications
-- ---------------------------------------------------------------------------
create table if not exists pagewright.publications (
  id             uuid primary key default gen_random_uuid(),
  owner          uuid not null references pagewright.profiles (id) on delete cascade,
  kind           text not null default 'book' check (kind in ('book', 'video')),
  title          text not null check (char_length(title) between 1 and 140),
  description    text not null default '' check (char_length(description) <= 1200),
  category       text not null default 'Other' check (char_length(category) <= 40),
  page_count     int  not null default 0 check (page_count >= 0),
  cover_path     text,
  original_path  text,           -- original PDF or video, offered as a download when allowed
  allow_download boolean not null default true,
  allow_share    boolean not null default true,
  status         text not null default 'draft' check (status in ('draft', 'published')),
  views          bigint not null default 0,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  -- Full-text search over title and description, built with the core 'simple' configuration
  -- (no extensions needed). The site sends prefix queries such as 'pott:*'.
  search         tsvector generated always as (
                   to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(description, ''))
                 ) stored
);

create index if not exists publications_owner_idx on pagewright.publications (owner, created_at desc);
create index if not exists publications_published_idx on pagewright.publications (created_at desc) where status = 'published';
create index if not exists publications_category_idx on pagewright.publications (category) where status = 'published';
create index if not exists publications_search_idx on pagewright.publications using gin (search);

-- ---------------------------------------------------------------------------
-- pages
-- ---------------------------------------------------------------------------
create table if not exists pagewright.pages (
  id             uuid primary key default gen_random_uuid(),
  publication_id uuid not null references pagewright.publications (id) on delete cascade,
  idx            int  not null check (idx >= 0),
  type           text not null check (type in ('image', 'video')),
  path           text not null,
  thumb_path     text,
  poster_path    text,
  width          int,
  height         int,
  duration_s     real,
  unique (publication_id, idx)
);

-- ---------------------------------------------------------------------------
-- updated_at trigger (on Pagewright's own table only)
-- ---------------------------------------------------------------------------
create or replace function pagewright.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists publications_set_updated_at on pagewright.publications;
create trigger publications_set_updated_at
  before update on pagewright.publications
  for each row execute function pagewright.set_updated_at();

-- ---------------------------------------------------------------------------
-- ensure_profile(): lazily create the signed-in user's profile
-- ---------------------------------------------------------------------------
-- The handle is random ("reader_" + 8 hex characters) and the display name starts as "Reader".
-- Nothing is derived from the user's email, so no personal data is published by default; users
-- choose a public name and handle on the Settings page.
create or replace function pagewright.ensure_profile()
returns pagewright.profiles
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  candidate text;
  result pagewright.profiles;
begin
  if uid is null then
    raise exception 'Sign in first' using errcode = '42501';
  end if;

  select * into result from pagewright.profiles where id = uid;
  if found then
    return result;
  end if;

  loop
    candidate := 'reader_' || substr(md5(gen_random_uuid()::text), 1, 8);
    begin
      insert into pagewright.profiles (id, handle, display_name)
      values (uid, candidate, 'Reader')
      on conflict (id) do nothing;
      exit;
    exception when unique_violation then
      -- handle taken: try another
    end;
  end loop;

  select * into result from pagewright.profiles where id = uid;
  return result;
end;
$$;

-- ---------------------------------------------------------------------------
-- increment_views(): callable by anyone, only touches published rows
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
  returning views;
$$;

revoke all on function pagewright.ensure_profile() from public;
revoke all on function pagewright.increment_views(uuid) from public;
revoke all on function pagewright.set_updated_at() from public;
grant execute on function pagewright.ensure_profile() to authenticated;
grant execute on function pagewright.increment_views(uuid) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Table privileges (explicit; nothing relies on the project's default grants)
-- Clients may not write ids of others, view counts, timestamps or the search column.
-- ---------------------------------------------------------------------------
revoke all on pagewright.profiles, pagewright.publications, pagewright.pages from public, anon, authenticated;

grant select on pagewright.profiles, pagewright.publications, pagewright.pages to anon, authenticated;

grant update (handle, display_name, bio) on pagewright.profiles to authenticated;

grant insert (id, owner, kind, title, description, category, page_count, cover_path, original_path,
              allow_download, allow_share, status)
  on pagewright.publications to authenticated;
grant update (kind, title, description, category, page_count, cover_path, original_path,
              allow_download, allow_share, status)
  on pagewright.publications to authenticated;
grant delete on pagewright.publications to authenticated;

grant insert, update, delete on pagewright.pages to authenticated;

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------
alter table pagewright.profiles enable row level security;
alter table pagewright.publications enable row level security;
alter table pagewright.pages enable row level security;

-- profiles (rows are created by ensure_profile(), which runs as the function owner)
drop policy if exists "Profiles are readable by everyone" on pagewright.profiles;
create policy "Profiles are readable by everyone"
  on pagewright.profiles for select
  to anon, authenticated
  using (true);

drop policy if exists "Users can update their own profile" on pagewright.profiles;
create policy "Users can update their own profile"
  on pagewright.profiles for update
  to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

-- publications
drop policy if exists "Published publications are readable by everyone" on pagewright.publications;
create policy "Published publications are readable by everyone"
  on pagewright.publications for select
  to anon, authenticated
  using (status = 'published' or owner = (select auth.uid()));

drop policy if exists "Users can create their own publications" on pagewright.publications;
create policy "Users can create their own publications"
  on pagewright.publications for insert
  to authenticated
  with check (owner = (select auth.uid()));

drop policy if exists "Users can update their own publications" on pagewright.publications;
create policy "Users can update their own publications"
  on pagewright.publications for update
  to authenticated
  using (owner = (select auth.uid()))
  with check (owner = (select auth.uid()));

drop policy if exists "Users can delete their own publications" on pagewright.publications;
create policy "Users can delete their own publications"
  on pagewright.publications for delete
  to authenticated
  using (owner = (select auth.uid()));

-- pages: visibility and ownership follow the parent publication
drop policy if exists "Pages of visible publications are readable" on pagewright.pages;
create policy "Pages of visible publications are readable"
  on pagewright.pages for select
  to anon, authenticated
  using (exists (
    select 1 from pagewright.publications p
    where p.id = pages.publication_id
      and (p.status = 'published' or p.owner = (select auth.uid()))
  ));

drop policy if exists "Owners can add pages" on pagewright.pages;
create policy "Owners can add pages"
  on pagewright.pages for insert
  to authenticated
  with check (exists (
    select 1 from pagewright.publications p
    where p.id = pages.publication_id and p.owner = (select auth.uid())
  ));

drop policy if exists "Owners can update pages" on pagewright.pages;
create policy "Owners can update pages"
  on pagewright.pages for update
  to authenticated
  using (exists (
    select 1 from pagewright.publications p
    where p.id = pages.publication_id and p.owner = (select auth.uid())
  ))
  with check (exists (
    select 1 from pagewright.publications p
    where p.id = pages.publication_id and p.owner = (select auth.uid())
  ));

drop policy if exists "Owners can delete pages" on pagewright.pages;
create policy "Owners can delete pages"
  on pagewright.pages for delete
  to authenticated
  using (exists (
    select 1 from pagewright.publications p
    where p.id = pages.publication_id and p.owner = (select auth.uid())
  ));

create index if not exists pages_publication_idx on pagewright.pages (publication_id, idx);

-- ---------------------------------------------------------------------------
-- Storage: public-read bucket "pagewright-media", 50 MB per file (free-tier limit)
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'pagewright-media', 'pagewright-media', true, 52428800,
  array[
    'image/webp', 'image/jpeg', 'image/png', 'image/gif', 'image/avif',
    'video/mp4', 'video/webm', 'video/quicktime',
    'application/pdf'
  ]
)
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Files are stored as <user id>/<publication id>/<file>. Public read happens through the
-- bucket's public URL; these policies cover the authenticated API (upload, list, delete).
drop policy if exists "pagewright_media_owner_select" on storage.objects;
create policy "pagewright_media_owner_select"
  on storage.objects for select
  to authenticated
  using (bucket_id = 'pagewright-media' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "pagewright_media_owner_insert" on storage.objects;
create policy "pagewright_media_owner_insert"
  on storage.objects for insert
  to authenticated
  with check (bucket_id = 'pagewright-media' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "pagewright_media_owner_update" on storage.objects;
create policy "pagewright_media_owner_update"
  on storage.objects for update
  to authenticated
  using (bucket_id = 'pagewright-media' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'pagewright-media' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "pagewright_media_owner_delete" on storage.objects;
create policy "pagewright_media_owner_delete"
  on storage.objects for delete
  to authenticated
  using (bucket_id = 'pagewright-media' and (storage.foldername(name))[1] = (select auth.uid())::text);
