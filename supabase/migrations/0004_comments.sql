-- Pagewright 0004: comments on publications.
--
-- Run once in the SQL Editor after 0001-0003. Safe to re-run. Only touches the "pagewright"
-- schema; nothing else in the project changes.
--
--   * Anyone can read comments on a published publication.
--   * Signed-in users can comment on published publications whose owner allows comments.
--   * A comment can be deleted by its author or by the publication's owner (moderation).
--   * Comments cannot be edited (delete and re-post instead), which keeps threads honest.
--   * A database-side limit stops floods: 5 comments a minute and 200 a day per person.

-- Owners can turn comments off per publication (on by default).
alter table pagewright.publications
  add column if not exists allow_comments boolean not null default true;
grant update (allow_comments) on pagewright.publications to authenticated;

create table if not exists pagewright.comments (
  id             uuid primary key default gen_random_uuid(),
  publication_id uuid not null references pagewright.publications (id) on delete cascade,
  author         uuid not null default auth.uid() references pagewright.profiles (id) on delete cascade,
  body           text not null,
  page           integer,
  created_at     timestamptz not null default now(),
  constraint comments_body_check check (char_length(btrim(body)) between 1 and 1000),
  constraint comments_page_check check (page is null or page between 1 and 10000)
);

create index if not exists comments_publication_idx on pagewright.comments (publication_id, created_at desc);
create index if not exists comments_author_idx on pagewright.comments (author, created_at desc);

-- Flood limit. Runs as the caller (who can see their own comments). The advisory lock makes one
-- person's inserts run one at a time, so a burst of parallel requests cannot all slip past the
-- count. (Someone with several accounts gets the limit per account.)
create or replace function pagewright.comments_rate_limit()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(new.author::text, 0));
  if (select count(*) from pagewright.comments c
      where c.author = new.author and c.created_at > now() - interval '1 minute') >= 5 then
    raise exception 'You are commenting too fast. Wait a minute and try again.' using errcode = 'P0001';
  end if;
  if (select count(*) from pagewright.comments c
      where c.author = new.author and c.created_at > now() - interval '1 day') >= 200 then
    raise exception 'You have reached today''s comment limit.' using errcode = 'P0001';
  end if;
  new.created_at := now();
  return new;
end;
$$;

drop trigger if exists comments_rate_limit on pagewright.comments;
create trigger comments_rate_limit
  before insert on pagewright.comments
  for each row execute function pagewright.comments_rate_limit();

-- Privileges: only the columns a commenter chooses can be written; id, author and
-- created_at come from defaults (and the policy checks author = the caller).
-- Start from nothing, as 0001 does, so no project-wide default privileges (for example a
-- TRUNCATE grant, which ignores Row Level Security) apply to this table.
revoke all on pagewright.comments from public, anon, authenticated;
grant select on pagewright.comments to anon, authenticated;
grant insert (publication_id, body, page) on pagewright.comments to authenticated;
grant delete on pagewright.comments to authenticated;

alter table pagewright.comments enable row level security;

drop policy if exists "Comments on published publications are readable" on pagewright.comments;
create policy "Comments on published publications are readable"
  on pagewright.comments for select
  to anon, authenticated
  using (exists (
    select 1 from pagewright.publications p
    where p.id = comments.publication_id
      and (p.status = 'published' or p.owner = (select auth.uid()))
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
    )
  );

drop policy if exists "Authors and publication owners can delete comments" on pagewright.comments;
create policy "Authors and publication owners can delete comments"
  on pagewright.comments for delete
  to authenticated
  using (
    author = (select auth.uid())
    or exists (
      select 1 from pagewright.publications p
      where p.id = comments.publication_id and p.owner = (select auth.uid())
    )
  );
