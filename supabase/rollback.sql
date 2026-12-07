-- Pagewright: remove everything supabase/migrations/0001_init.sql created.
--
-- Only touches Pagewright's own objects: the "pagewright" schema, the four storage policies
-- named pagewright_media_*, and the "pagewright-media" bucket. Other apps in the same project
-- are not affected.
--
-- Step 1 (Dashboard, before running this): Storage > pagewright-media > "Empty bucket".
--   Supabase does not allow deleting stored files with SQL, so the bucket must be emptied
--   through the Dashboard or the Storage API first. If you skip this, the script still removes
--   the schema and policies and tells you the bucket was kept.
-- Step 2: paste this file into the SQL Editor and run it.
-- Step 3: remove "pagewright" from Project Settings > API (Data API) > Exposed schemas, and the
--   Pagewright entries from Auth > URL Configuration > Redirect URLs.
--
-- This permanently deletes every Pagewright publication, page record and profile.

drop policy if exists "pagewright_media_owner_select" on storage.objects;
drop policy if exists "pagewright_media_owner_insert" on storage.objects;
drop policy if exists "pagewright_media_owner_update" on storage.objects;
drop policy if exists "pagewright_media_owner_delete" on storage.objects;

drop schema if exists pagewright cascade;

do $$
begin
  if exists (select 1 from storage.objects where bucket_id = 'pagewright-media') then
    raise notice 'Bucket pagewright-media still holds files, so it was kept. Empty it in Storage, then run: delete from storage.buckets where id = ''pagewright-media'';';
  else
    begin
      delete from storage.buckets where id = 'pagewright-media';
    exception when others then
      raise notice 'Could not delete bucket pagewright-media with SQL (%). Delete it in the Storage page instead.', sqlerrm;
    end;
  end if;
end;
$$;
