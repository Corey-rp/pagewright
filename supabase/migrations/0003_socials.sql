-- Pagewright 0003: social posts as flipbook pages, and social links on publisher profiles.
-- Safe to run more than once. Touches only the pagewright schema.
--
-- pages: a new page type 'embed' (a YouTube, Vimeo, Instagram, TikTok, X, Spotify or
--   SoundCloud post). Embed rows store the provider, the post id and the canonical post URL;
--   they have no storage files, so path may be null for them (and only for them).
-- profiles: socials, a small JSON object of normalised https links ({"instagram": "https://..."}).
--
-- Grants: 0001 grants table-level insert and update on pagewright.pages to authenticated, so the
-- new page columns need no grant. profiles has column-level update grants, so socials is added
-- to them below. Row Level Security is unchanged: owners still write only their own rows, and
-- everyone can read profiles and the pages of published publications.

-- ---------------------------------------------------------------------------
-- pages: the 'embed' type

alter table pagewright.pages
  add column if not exists embed_provider text,
  add column if not exists embed_id       text,
  add column if not exists embed_url      text;

-- Replace the type check (0001 created it unnamed, so look it up) with a named one.
do $$
declare
  c record;
begin
  for c in
    select con.conname
    from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    join pg_namespace nsp on nsp.oid = rel.relnamespace
    where nsp.nspname = 'pagewright' and rel.relname = 'pages' and con.contype = 'c'
      and pg_get_constraintdef(con.oid) ilike '%type%'
      and pg_get_constraintdef(con.oid) ilike '%image%'
      and con.conname <> 'pages_embed_check'
  loop
    execute format('alter table pagewright.pages drop constraint %I', c.conname);
  end loop;
end;
$$;

alter table pagewright.pages
  add constraint pages_type_check check (type in ('image', 'video', 'embed'));

-- Embed rows carry a known provider, an id and an https URL; other rows carry none of them.
alter table pagewright.pages drop constraint if exists pages_embed_check;
alter table pagewright.pages
  add constraint pages_embed_check check (
    case when type = 'embed' then
      embed_provider in ('youtube', 'vimeo', 'instagram', 'tiktok', 'x', 'spotify', 'soundcloud')
      and embed_id is not null and char_length(embed_id) between 1 and 200
      and embed_url is not null and char_length(embed_url) <= 500 and embed_url like 'https://%'
    else
      embed_provider is null and embed_id is null and embed_url is null
    end
  );

-- Only embed pages may have no file.
alter table pagewright.pages alter column path drop not null;
alter table pagewright.pages drop constraint if exists pages_path_check;
alter table pagewright.pages
  add constraint pages_path_check check (path is not null or type = 'embed');

comment on column pagewright.pages.embed_provider is 'Embed pages: youtube, vimeo, instagram, tiktok, x, spotify or soundcloud.';
comment on column pagewright.pages.embed_id is 'Embed pages: the post id parsed from the URL (the player URL is built from it in the browser).';
comment on column pagewright.pages.embed_url is 'Embed pages: the canonical https URL of the post.';

-- ---------------------------------------------------------------------------
-- profiles: social links

alter table pagewright.profiles
  add column if not exists socials jsonb not null default '{}'::jsonb;

alter table pagewright.profiles drop constraint if exists profiles_socials_check;
alter table pagewright.profiles
  add constraint profiles_socials_check check (jsonb_typeof(socials) = 'object' and pg_column_size(socials) < 4096);

comment on column pagewright.profiles.socials is 'Publisher social links: {"instagram": "https://www.instagram.com/name", ...}. Normalised in the browser.';

-- Existing column grants (handle, display_name, bio) stay; this adds socials.
grant update (socials) on pagewright.profiles to authenticated;
