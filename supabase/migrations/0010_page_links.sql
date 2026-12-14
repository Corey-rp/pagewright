-- Pagewright 0010: clickable links on pages.
--
-- Run after 0009_collections.sql, in the SQL Editor of the project that holds the "pagewright"
-- schema. Safe to run more than once. Changes nothing outside the "pagewright" schema.
--
-- pages.links holds up to 30 areas on an image page. Each area is a box measured on the page
-- image (x, y, w, h from 0 to 1) that opens a web address (url, https/http/mailto only) or turns
-- to another page (page, 1-based). Who can read and change pages is unchanged; adding or changing
-- links needs the Starter plan or above.

alter table pagewright.pages
  add column if not exists links jsonb not null default '[]'::jsonb;

alter table pagewright.pages drop constraint if exists pages_links_check;
alter table pagewright.pages
  add constraint pages_links_check check (
    jsonb_typeof(links) = 'array'
    and jsonb_array_length(links) <= 30
    and octet_length(links::text) <= 20000
  );

grant update (links) on pagewright.pages to authenticated;

-- Every area must be a well-formed box with exactly one target. Web addresses are limited to
-- safe schemes so a link can never run script in the reader.
create or replace function pagewright.check_page_links()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  a jsonb;
  owner_plan text;
begin
  if jsonb_array_length(new.links) = 0 then return new; end if;
  if tg_op = 'UPDATE' and new.links is not distinct from old.links then return new; end if;

  for a in select * from jsonb_array_elements(new.links) loop
    if jsonb_typeof(a) <> 'object'
       or not (a ?& array['x', 'y', 'w', 'h'])
       or jsonb_typeof(a->'x') <> 'number' or jsonb_typeof(a->'y') <> 'number'
       or jsonb_typeof(a->'w') <> 'number' or jsonb_typeof(a->'h') <> 'number'
       or (a->>'x')::numeric < 0 or (a->>'y')::numeric < 0
       or (a->>'w')::numeric <= 0 or (a->>'h')::numeric <= 0
       or (a->>'x')::numeric + (a->>'w')::numeric > 1.0001
       or (a->>'y')::numeric + (a->>'h')::numeric > 1.0001 then
      raise exception 'A link area is outside the page.' using errcode = '23514';
    end if;
    if (a ? 'url') = (a ? 'page') then
      raise exception 'Each link needs a web address or a page number.' using errcode = '23514';
    end if;
    if a ? 'url' and (
         jsonb_typeof(a->'url') <> 'string'
         or char_length(a->>'url') > 500
         or (a->>'url') !~* '^(https?://[^\s<>"]+|mailto:[^\s<>"]+)$') then
      raise exception 'Links must start with https://, http:// or mailto:.' using errcode = '23514';
    end if;
    if a ? 'page' and (jsonb_typeof(a->'page') <> 'number' or (a->>'page')::numeric < 1 or (a->>'page')::numeric > 10000) then
      raise exception 'A page link needs a page number.' using errcode = '23514';
    end if;
  end loop;

  -- New or changed links need Starter or above. Saving a new page order inserts copies of the
  -- existing pages before the old ones are removed, so an insert whose links already exist on a
  -- page of the same publication is a copy and is always allowed.
  if tg_op = 'INSERT' and exists (
    select 1 from pagewright.pages p2
     where p2.publication_id = new.publication_id and p2.links = new.links
  ) then
    return new;
  end if;
  begin
    select coalesce(pr.plan, 'free') into owner_plan
      from pagewright.publications p join pagewright.profiles pr on pr.id = p.owner
     where p.id = new.publication_id;
    if coalesce(owner_plan, 'free') = 'free' then
      raise exception 'Clickable links come with the Starter plan.'
        using errcode = 'P0001', hint = 'pagewright_plan';
    end if;
  end;
  return new;
end;
$$;
revoke all on function pagewright.check_page_links() from public;

drop trigger if exists pages_links_check on pagewright.pages;
create trigger pages_links_check
  before insert or update of links on pagewright.pages
  for each row execute function pagewright.check_page_links();

notify pgrst, 'reload schema';
