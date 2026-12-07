-- Pagewright 0002: keep the original source of each page (full-resolution image, or the source
-- PDF plus the page's 0-based index in it). Safe to run more than once. Touches only the
-- pagewright schema.
--
-- Grants: 0001 grants table-level insert and update on pagewright.pages to authenticated
-- (not column-level), so these new columns are covered without widening any privilege.
-- Row Level Security on pages (owner of the parent publication) still decides which rows.
-- Storage: the pagewright-media bucket already allows image/jpeg, image/png, image/webp,
-- image/gif, image/avif and application/pdf, so original files need no bucket change.

alter table pagewright.pages
  add column if not exists original_path   text,
  add column if not exists original_page   int,
  add column if not exists original_width  int,
  add column if not exists original_height int;

comment on column pagewright.pages.original_path is 'Storage path of the full-resolution original (image file or source PDF). Null when it was too large to keep.';
comment on column pagewright.pages.original_page is '0-based page index inside original_path when it is a PDF; null for image originals.';
