-- Pagewright 0015: publisher branding for Pro and Team (logo, accent colour, no Pagewright
-- mark, own back cover).
--
-- Run after 0001-0014, in the SQL Editor of the project that holds the "pagewright" schema.
-- Safe to run more than once.
--
-- What this touches outside the "pagewright" schema: nothing. The logo is a file in the existing
-- public bucket "pagewright-media", under the owner's own folder (<user id>/brand/...), so the
-- storage policies from 0001 (bucket_id and owner folder) already cover it.
--
-- Who may set it: a trigger refuses non-default branding unless the account is on Pro or Team.
-- Who may read it: the columns themselves stay private (profiles keeps its column-level select
-- grants from 0006); readers get the effective branding through owner_branding(), which returns
-- nothing unless the owner is on Pro or Team right now. A downgraded account keeps its saved
-- branding but readers stop seeing it.

-- ---------------------------------------------------------------------------
-- Columns and checks
-- ---------------------------------------------------------------------------
alter table pagewright.profiles
  add column if not exists brand_logo_path text,
  add column if not exists brand_color text,
  add column if not exists brand_hide_mark boolean not null default false,
  add column if not exists brand_back_mode text not null default 'pagewright',
  add column if not exists brand_back_text text,
  add column if not exists brand_back_url text;

alter table pagewright.profiles drop constraint if exists profiles_brand_check;
alter table pagewright.profiles add constraint profiles_brand_check check (
  (brand_color is null or brand_color ~ '^#[0-9A-Fa-f]{6}$')
  and brand_back_mode in ('pagewright', 'custom')
  and (brand_back_text is null or char_length(brand_back_text) <= 120)
  and (brand_back_url is null or (brand_back_url ~* '^https://[^[:space:]<>"]+$' and char_length(brand_back_url) <= 500))
  -- the logo must live in the owner's own folder of pagewright-media
  and (brand_logo_path is null or (
        left(brand_logo_path, char_length(id::text) + 1) = id::text || '/'
        and brand_logo_path !~ '\.\.'
        and char_length(brand_logo_path) <= 300))
);

-- Owners edit their own branding (profiles has column-level update grants, see 0001 and 0003).
grant update (brand_logo_path, brand_color, brand_hide_mark, brand_back_mode, brand_back_text, brand_back_url)
  on pagewright.profiles to authenticated;

-- The columns are not added to the select grant from 0006: the owner reads them through
-- ensure_profile() (which returns the whole row to its owner), everyone else through
-- owner_branding() below.

-- ---------------------------------------------------------------------------
-- Plan check: only Pro and Team accounts may set branding
-- ---------------------------------------------------------------------------
create or replace function pagewright.check_branding_plan()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  has_branding boolean;
  changed boolean;
begin
  has_branding := new.brand_logo_path is not null
    or new.brand_color is not null
    or new.brand_hide_mark
    or new.brand_back_mode <> 'pagewright'
    or new.brand_back_text is not null
    or new.brand_back_url is not null;
  if tg_op = 'INSERT' then
    changed := true;
  else
    changed := (new.brand_logo_path, new.brand_color, new.brand_hide_mark, new.brand_back_mode, new.brand_back_text, new.brand_back_url)
      is distinct from
      (old.brand_logo_path, old.brand_color, old.brand_hide_mark, old.brand_back_mode, old.brand_back_text, old.brand_back_url);
  end if;
  -- Clearing everything is always allowed, and so is saving values that did not change.
  if has_branding and changed and coalesce(new.plan, 'free') not in ('pro', 'team') then
    raise exception 'Branding needs the Pro plan.'
      using errcode = 'P0001', hint = 'pagewright_plan';
  end if;
  return new;
end;
$$;

revoke all on function pagewright.check_branding_plan() from public;

drop trigger if exists profiles_branding_plan on pagewright.profiles;
create trigger profiles_branding_plan
  before insert or update of brand_logo_path, brand_color, brand_hide_mark, brand_back_mode, brand_back_text, brand_back_url
  on pagewright.profiles
  for each row execute function pagewright.check_branding_plan();

-- ---------------------------------------------------------------------------
-- What readers see: the owner's branding, only while the owner is on Pro or Team
-- ---------------------------------------------------------------------------
create or replace function pagewright.owner_branding(p_owner uuid)
returns table (logo_path text, color text, hide_mark boolean, back_mode text, back_text text, back_url text)
language sql
stable
security definer
set search_path = ''
as $$
  select pr.brand_logo_path, pr.brand_color, pr.brand_hide_mark, pr.brand_back_mode, pr.brand_back_text, pr.brand_back_url
  from pagewright.profiles pr
  where pr.id = p_owner
    and pr.plan in ('pro', 'team')
    and (pr.brand_logo_path is not null or pr.brand_color is not null or pr.brand_hide_mark
         or pr.brand_back_mode <> 'pagewright' or pr.brand_back_text is not null or pr.brand_back_url is not null);
$$;

revoke all on function pagewright.owner_branding(uuid) from public;
grant execute on function pagewright.owner_branding(uuid) to anon, authenticated;
