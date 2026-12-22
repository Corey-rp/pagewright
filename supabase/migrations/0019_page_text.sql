-- Pagewright 0019: the words and headings of PDF pages.
--
-- Run after 0018_team_billing.sql, in the SQL Editor of the project that holds the "pagewright"
-- schema. Safe to run more than once. Changes nothing outside the "pagewright" schema.
--
-- A PDF page is stored as a picture. page_texts keeps what the picture loses: the text on the page
-- (search inside a book, reading as text) and the headings of the PDF's own contents list that
-- point at the page. A row belongs to a page by its image path, which stays the same when pages
-- are reordered, so text and contents follow their page.
--
-- This is a separate table, not a column on pages, because the pages of a book for sale are
-- readable by everyone (only their files are locked). Text of a locked page must be locked too:
-- the rule below is the same one that guards the page's image.

create table if not exists pagewright.page_texts (
  publication_id uuid not null references pagewright.publications (id) on delete cascade,
  path text not null,
  body text not null default '',
  headings jsonb not null default '[]'::jsonb,
  has_text boolean generated always as (body <> '') stored,
  primary key (publication_id, path),
  constraint page_texts_path_check check (split_part(path, '/', 2) = publication_id::text and char_length(path) <= 300),
  constraint page_texts_body_check check (char_length(body) <= 20000),
  constraint page_texts_headings_check check (
    jsonb_typeof(headings) = 'array'
    and jsonb_array_length(headings) <= 60
    and octet_length(headings::text) <= 20000
  )
);

alter table pagewright.page_texts enable row level security;
revoke all on pagewright.page_texts from public, anon, authenticated;
grant select on pagewright.page_texts to anon, authenticated;
grant insert (publication_id, path, body, headings) on pagewright.page_texts to authenticated;
grant update (publication_id, path, body, headings) on pagewright.page_texts to authenticated;
grant delete on pagewright.page_texts to authenticated;

-- Readable with the book (the publications policies decide that: public, unlisted by id, private,
-- team), and for a book on sale only where the page's own image is: preview pages, or a purchase.
drop policy if exists "Page text is readable with its page" on pagewright.page_texts;
create policy "Page text is readable with its page"
  on pagewright.page_texts for select
  to anon, authenticated
  using (exists (
    select 1 from pagewright.publications p
     where p.id = page_texts.publication_id
       and (p.price_cents is null
            or p.owner = (select auth.uid())
            or pagewright.can_read_sale_object(page_texts.path))
  ));

-- Written by whoever may edit the book, and only for a page the book has.
drop policy if exists "Editors add page text" on pagewright.page_texts;
create policy "Editors add page text"
  on pagewright.page_texts for insert
  to authenticated
  with check (
    exists (
      select 1 from pagewright.publications p
       where p.id = page_texts.publication_id
         and (p.owner = (select auth.uid())
              or (p.team_id is not null and p.team_id = any ((select pagewright.my_teams('editor'))::uuid[]))))
    and exists (
      select 1 from pagewright.pages g
       where g.publication_id = page_texts.publication_id and g.path = page_texts.path)
  );

drop policy if exists "Editors change page text" on pagewright.page_texts;
create policy "Editors change page text"
  on pagewright.page_texts for update
  to authenticated
  using (exists (
    select 1 from pagewright.publications p
     where p.id = page_texts.publication_id
       and (p.owner = (select auth.uid())
            or (p.team_id is not null and p.team_id = any ((select pagewright.my_teams('editor'))::uuid[])))
  ))
  with check (
    exists (
      select 1 from pagewright.publications p
       where p.id = page_texts.publication_id
         and (p.owner = (select auth.uid())
              or (p.team_id is not null and p.team_id = any ((select pagewright.my_teams('editor'))::uuid[]))))
    and exists (
      select 1 from pagewright.pages g
       where g.publication_id = page_texts.publication_id and g.path = page_texts.path)
  );

drop policy if exists "Editors remove page text" on pagewright.page_texts;
create policy "Editors remove page text"
  on pagewright.page_texts for delete
  to authenticated
  using (exists (
    select 1 from pagewright.publications p
     where p.id = page_texts.publication_id
       and (p.owner = (select auth.uid())
            or (p.team_id is not null and p.team_id = any ((select pagewright.my_teams('editor'))::uuid[])))
  ));

-- Removing a page removes its text. Saving a new page order inserts copies of the kept pages
-- before the old rows go, so text is only dropped when no row uses the image any more.
create or replace function pagewright.drop_page_text()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from pagewright.page_texts t
   where t.publication_id = old.publication_id
     and t.path = old.path
     and not exists (
       select 1 from pagewright.pages g
        where g.publication_id = old.publication_id and g.path = old.path);
  return null;
end;
$$;
revoke all on function pagewright.drop_page_text() from public;

drop trigger if exists pages_drop_text on pagewright.pages;
create trigger pages_drop_text
  after delete on pagewright.pages
  for each row when (old.path is not null)
  execute function pagewright.drop_page_text();

notify pgrst, 'reload schema';
