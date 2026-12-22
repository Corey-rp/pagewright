-- Pagewright 0024: bigger files on the paid plans, checked by the server.
--
--   Free 50 MB, Starter 100 MB, Pro and Team 250 MB per file. A team book follows its owner's plan.
--
-- First: in Supabase, Storage > Settings, set the global file size limit to at least 250 MB. That needs
-- a paid Supabase plan (the free one stops at 50 MB). Then run this in the SQL Editor after 0023.
-- Safe to run again. js/config.js (PLAN_FILE_MB) holds the same numbers for the site: change both.
--
-- What it changes:
--   * file_size_limit on the two Pagewright buckets.
--   * One policy, "pagewright_plan_file_size". Storage tells the database how large a file is before it
--     takes it, and again with the real size when it has arrived, so a file above the plan's size is
--     refused. It also refuses pre-signed upload links, which would skip the second check (Pagewright
--     does not use them). It only adds a condition for the two Pagewright buckets; every other bucket
--     works as before.
--   * A check on pages and publications, so a file above the plan's size cannot be used in a book either.
-- Files people already have stay, on any plan, and still open, move and download.

update storage.buckets
   set file_size_limit = 262144000  -- 250 MB
 where id in ('pagewright-media', 'pagewright-private');

create or replace function pagewright.plan_file_bytes(p_plan text)
returns bigint
language sql
immutable
set search_path = ''
as $$
  select 1048576::bigint * case p_plan when 'team' then 250 when 'pro' then 250 when 'starter' then 100 else 50 end;
$$;
revoke all on function pagewright.plan_file_bytes(text) from public;

-- May the caller upload a file of this size to this path (<owner id>/<publication id>/<file>)?
-- Whether the path is theirs at all is for the other policies.
create or replace function pagewright.upload_fits(obj text, meta jsonb)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  bytes bigint;
  book_owner uuid;
  owner_plan text;
begin
  -- A pre-signed upload is stored without asking these policies about its size, so none are handed out.
  if coalesce(current_setting('storage.operation', true), '') like '%sign_upload_url' then return false; end if;
  bytes := greatest((meta ->> 'contentLength')::numeric, (meta ->> 'size')::numeric);
  if bytes is null or bytes <= pagewright.plan_file_bytes('free') then return true; end if;
  book_owner := (storage.foldername(obj))[1]::uuid;
  if book_owner is distinct from auth.uid() and not pagewright.can_team_object(obj, 'editor') then return false; end if;
  select pr.plan into owner_plan from pagewright.profiles pr where pr.id = book_owner;
  -- Moving a file between the two buckets (who can see a book) is an update, so it is not checked here.
  return bytes <= pagewright.plan_file_bytes(owner_plan);
exception when invalid_text_representation or numeric_value_out_of_range then
  return false;
end;
$$;
revoke all on function pagewright.upload_fits(text, jsonb) from public, anon;
grant execute on function pagewright.upload_fits(text, jsonb) to authenticated;

drop policy if exists "pagewright_plan_file_size" on storage.objects;
create policy "pagewright_plan_file_size"
  on storage.objects
  as restrictive
  for insert
  to authenticated
  with check (
    case when bucket_id in ('pagewright-media', 'pagewright-private') then pagewright.upload_fits(name, metadata) else true end
  );

-- The second check uses the size of the stored file itself.
create or replace function pagewright.check_file_size()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  book uuid;
  files text[];
  owner_plan text;
begin
  if tg_table_name = 'pages' then
    book := new.publication_id;
    files := array[new.path, new.thumb_path, new.poster_path, new.original_path];
    select pr.plan into owner_plan
      from pagewright.publications p join pagewright.profiles pr on pr.id = p.owner
     where p.id = book;
  else
    book := new.id;
    files := array[new.cover_path, new.original_path];
    select pr.plan into owner_plan from pagewright.profiles pr where pr.id = new.owner;
  end if;
  -- Files already in this book stay: saving a new page order inserts copies of the pages first.
  if exists (
    select 1 from storage.objects o
     where o.bucket_id in ('pagewright-media', 'pagewright-private')
       and o.name = any (files)
       and (o.metadata ->> 'size')::numeric > pagewright.plan_file_bytes(owner_plan)
       and not exists (
         select 1 from pagewright.pages x
          where x.publication_id = book and o.name in (x.path, x.thumb_path, x.poster_path, x.original_path))
       and not exists (
         select 1 from pagewright.publications y
          where y.id = book and o.name in (y.cover_path, y.original_path))
  ) then
    raise exception 'That file is larger than the plan allows (% MB).', pagewright.plan_file_bytes(owner_plan) / 1048576
      using errcode = 'P0001', hint = 'pagewright_plan';
  end if;
  return new;
end;
$$;
revoke all on function pagewright.check_file_size() from public;

drop trigger if exists pages_file_size on pagewright.pages;
create trigger pages_file_size
  before insert or update of path, thumb_path, poster_path, original_path, publication_id on pagewright.pages
  for each row execute function pagewright.check_file_size();

drop trigger if exists publications_file_size on pagewright.publications;
create trigger publications_file_size
  before insert or update of cover_path, original_path on pagewright.publications
  for each row execute function pagewright.check_file_size();

notify pgrst, 'reload schema';

-- What to expect: two rows, both 250.
select id as bucket, file_size_limit / 1048576 as largest_file_mb
  from storage.buckets where id in ('pagewright-media', 'pagewright-private') order by id;
