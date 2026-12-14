-- Pagewright 0012: fixes the free preview pages of books for sale (after 0011_sales.sql).
-- Pages were counted by their sort key (idx, e.g. 600000) instead of their position, so no
-- preview page was readable. Safe to run more than once.

create or replace function pagewright.can_read_sale_object(obj text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  parts text[] := storage.foldername(obj);
  pid uuid;
  p record;
  total integer;
begin
  if coalesce(array_length(parts, 1), 0) < 2 then return false; end if;
  begin pid := parts[2]::uuid; exception when others then return false; end;
  select id, owner, cover_path, price_cents, preview_pages, status, visibility into p
    from pagewright.publications where id = pid and owner::text = parts[1];
  if not found or p.price_cents is null or p.status <> 'published' or p.visibility <> 'public' then
    return false;
  end if;
  if obj = p.cover_path then return true; end if;
  if auth.uid() is not null and exists (
    select 1 from pagewright.purchases pu
     where pu.publication_id = p.id and pu.buyer = auth.uid() and pu.status = 'paid'
       and pu.livemode = pagewright.sales_live()) then
    return true;
  end if;
  -- The first preview_pages pages by position are free (idx is a sort key, not a page number).
  -- At least one page always stays behind the paywall.
  select count(*) into total from pagewright.pages pg where pg.publication_id = p.id;
  return exists (
    select 1 from pagewright.pages pg
     where pg.publication_id = p.id
       and obj in (pg.path, pg.thumb_path, pg.poster_path)
       and (select count(*) from pagewright.pages q
             where q.publication_id = p.id and q.idx < pg.idx) < least(p.preview_pages, total - 1));
end;
$$;
revoke all on function pagewright.can_read_sale_object(text) from public;
grant execute on function pagewright.can_read_sale_object(text) to anon, authenticated;
