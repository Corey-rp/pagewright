-- Pagewright 0005: pin a comment to a spot on a page.
--
-- Run once in the SQL Editor after 0004. Safe to re-run. Only touches the "pagewright" schema.
--
--   * x and y are the spot on the page, from 0 to 1 (left to right, top to bottom), measured
--     on the page image itself, so a pin stays put at any size, zoom or reading mode.
--   * Both are empty for ordinary comments. A pinned comment must also name its page.
--   * Who can read, write and delete comments is unchanged (see 0004).

alter table pagewright.comments
  add column if not exists x real,
  add column if not exists y real;

alter table pagewright.comments drop constraint if exists comments_pin_check;
alter table pagewright.comments add constraint comments_pin_check check (
  (x is null and y is null)
  or (x is not null and y is not null and page is not null
      and x between 0 and 1 and y between 0 and 1)
);
-- (Written so it can never be NULL: a CHECK that comes out NULL would let a half pin through.)
-- The page number itself is checked by the site, not here: a pin on a page that does not
-- exist, or on a video page, is simply not shown.

-- Commenters may now also choose the spot. Column grants add to the ones from 0004.
grant insert (x, y) on pagewright.comments to authenticated;
