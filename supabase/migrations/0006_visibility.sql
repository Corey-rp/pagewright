-- Pagewright 0006: public, unlisted and private publications (a Pro feature).
--
-- Run after 0001-0005, in the SQL Editor of the project that holds the "pagewright" schema.
-- Safe to run more than once.
--
--   public    on the shelf, search and the publisher's profile; anyone can read it.
--   unlisted  not listed anywhere; readable only by someone who asks for it by id (a shared
--             link or an embed). The client sends that id in the "x-pw-pub" request header,
--             and the policies below only reveal an unlisted row whose id matches it, so the
--             API cannot be used to list unlisted publications.
--   private   only the owner can read it. Its files live in the locked "pagewright-private"
--             bucket and are shown through short-lived signed links.
--
-- What this touches outside the "pagewright" schema:
--   * a new storage bucket "pagewright-private" (not public, same limits as pagewright-media)
--   * four storage policies named "pagewright_private_owner_*" on storage.objects; each checks
--     bucket_id = 'pagewright-private', so none of them widens access to any other bucket.
--
-- Plans: profiles.plan is 'free' by default. Users cannot change it (no column grant), only
-- SQL run by the project owner can. Unlisted and private need 'pro' or 'team'; a trigger
-- enforces it, and switching back to public is always allowed.

-- ---------------------------------------------------------------------------
-- Columns
-- ---------------------------------------------------------------------------
alter table pagewright.profiles
  add column if not exists plan text not null default 'free';
alter table pagewright.profiles drop constraint if exists profiles_plan_check;
alter table pagewright.profiles
  add constraint profiles_plan_check check (plan in ('free', 'pro', 'team'));

alter table pagewright.publications
  add column if not exists visibility text not null default 'public';
alter table pagewright.publications drop constraint if exists publications_visibility_check;
alter table pagewright.publications
  add constraint publications_visibility_check check (visibility in ('public', 'unlisted', 'private'));

create index if not exists publications_public_idx
  on pagewright.publications (created_at desc)
  where status = 'published' and visibility = 'public';

-- Who is on which plan is private: everyone can still read the other profile columns, but
-- plan only comes back to its owner, through ensure_profile().
revoke select on pagewright.profiles from anon, authenticated;
grant select (id, handle, display_name, bio, socials, created_at) on pagewright.profiles to anon, authenticated;

-- Owners choose visibility when publishing and can change it later.
grant insert (visibility) on pagewright.publications to authenticated;
grant update (visibility) on pagewright.publications to authenticated;

-- The project owner's account starts on Pro so the feature can be used before paid plans exist.
-- (Matched by handle; change it here if yours differs.)
update pagewright.profiles set plan = 'pro' where handle = 'corey_rp';

-- ---------------------------------------------------------------------------
-- Plan check: only Pro and Team accounts may make a publication unlisted or private
-- ---------------------------------------------------------------------------
create or replace function pagewright.check_visibility_plan()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.visibility <> 'public'
     and (tg_op = 'INSERT' or new.visibility is distinct from old.visibility)
     and not exists (
       select 1 from pagewright.profiles pr
       where pr.id = new.owner and pr.plan in ('pro', 'team')
     )
  then
    raise exception 'Unlisted and private publications need the Pro plan.'
      using errcode = 'P0001', hint = 'pagewright_plan';
  end if;
  return new;
end;
$$;

revoke all on function pagewright.check_visibility_plan() from public;

drop trigger if exists publications_visibility_plan on pagewright.publications;
create trigger publications_visibility_plan
  before insert or update of visibility on pagewright.publications
  for each row execute function pagewright.check_visibility_plan();

-- ---------------------------------------------------------------------------
-- The publication id a request asks for (x-pw-pub header), or null
-- ---------------------------------------------------------------------------
create or replace function pagewright.requested_pub()
returns uuid
language plpgsql
stable
set search_path = ''
as $$
declare
  raw text;
begin
  raw := current_setting('request.headers', true)::json ->> 'x-pw-pub';
  if raw is null or raw !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return null;
  end if;
  return raw::uuid;
exception when others then
  return null;
end;
$$;

revoke all on function pagewright.requested_pub() from public;
grant execute on function pagewright.requested_pub() to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Read policies: public rows for everyone, unlisted rows only when asked for by id,
-- private rows (and drafts) only for the owner
-- ---------------------------------------------------------------------------
drop policy if exists "Published publications are readable by everyone" on pagewright.publications;
drop policy if exists "Publications are readable by visibility" on pagewright.publications;
create policy "Publications are readable by visibility"
  on pagewright.publications for select
  to anon, authenticated
  using (
    owner = (select auth.uid())
    or (status = 'published' and (
      visibility = 'public'
      or (visibility = 'unlisted' and id = (select pagewright.requested_pub()))
    ))
  );

drop policy if exists "Pages of visible publications are readable" on pagewright.pages;
create policy "Pages of visible publications are readable"
  on pagewright.pages for select
  to anon, authenticated
  using (exists (
    select 1 from pagewright.publications p
    where p.id = pages.publication_id
      and (
        p.owner = (select auth.uid())
        or (p.status = 'published' and (
          p.visibility = 'public'
          or (p.visibility = 'unlisted' and p.id = (select pagewright.requested_pub()))
        ))
      )
  ));

drop policy if exists "Comments on published publications are readable" on pagewright.comments;
create policy "Comments on published publications are readable"
  on pagewright.comments for select
  to anon, authenticated
  using (exists (
    select 1 from pagewright.publications p
    where p.id = comments.publication_id
      and (
        p.owner = (select auth.uid())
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
        )
    )
  );

-- Views only count for publications other people can read (the owner of a private one still
-- reads it, but those views are not counted).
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
  returning views;
$$;

revoke all on function pagewright.increment_views(uuid) from public;
grant execute on function pagewright.increment_views(uuid) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Storage: locked bucket "pagewright-private" for private publications' files
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'pagewright-private', 'pagewright-private', false, 52428800,
  array[
    'image/webp', 'image/jpeg', 'image/png', 'image/gif', 'image/avif',
    'video/mp4', 'video/webm', 'video/quicktime',
    'application/pdf'
  ]
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Files are stored as <user id>/<publication id>/<file>, as in pagewright-media. Only the owner
-- of the top folder can read (and so sign links for), add, change or delete them.
drop policy if exists "pagewright_private_owner_select" on storage.objects;
create policy "pagewright_private_owner_select"
  on storage.objects for select
  to authenticated
  using (bucket_id = 'pagewright-private' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "pagewright_private_owner_insert" on storage.objects;
create policy "pagewright_private_owner_insert"
  on storage.objects for insert
  to authenticated
  with check (bucket_id = 'pagewright-private' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "pagewright_private_owner_update" on storage.objects;
create policy "pagewright_private_owner_update"
  on storage.objects for update
  to authenticated
  using (bucket_id = 'pagewright-private' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'pagewright-private' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "pagewright_private_owner_delete" on storage.objects;
create policy "pagewright_private_owner_delete"
  on storage.objects for delete
  to authenticated
  using (bucket_id = 'pagewright-private' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- Ask PostgREST to pick up the new columns.
notify pgrst, 'reload schema';
