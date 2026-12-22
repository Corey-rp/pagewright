-- Pagewright 0022: selling needs Pro or Team, and uploaded video needs Starter or above.
--
-- Run this in the Supabase SQL Editor after 0021. Safe to run again. It only adds two checks
-- inside the pagewright schema and changes no data.
--
-- What people already have stays: a book already for sale keeps its price and keeps selling, and
-- published videos keep playing, on any plan. A book can always be made free again. Only a new or
-- changed price, and new videos, need the plan. A team book follows its owner's plan.
-- View counts and the GIF maker are limited by the site itself: GIFs are made in the browser.

create or replace function pagewright.check_paid_publication()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner_plan text;
begin
  select pr.plan into owner_plan from pagewright.profiles pr where pr.id = new.owner;
  owner_plan := coalesce(owner_plan, 'free');
  if new.price_cents is not null and owner_plan not in ('pro', 'team')
     and (tg_op = 'INSERT' or old.price_cents is distinct from new.price_cents or old.currency is distinct from new.currency) then
    raise exception 'Selling publications comes with the Pro plan.'
      using errcode = 'P0001', hint = 'pagewright_plan';
  end if;
  if new.kind = 'video' and owner_plan not in ('starter', 'pro', 'team')
     and (tg_op = 'INSERT' or old.kind is distinct from new.kind) then
    raise exception 'Video comes with the Starter plan.'
      using errcode = 'P0001', hint = 'pagewright_plan';
  end if;
  return new;
end;
$$;
revoke all on function pagewright.check_paid_publication() from public;

drop trigger if exists publications_paid_plan on pagewright.publications;
create trigger publications_paid_plan
  before insert or update of price_cents, currency, kind on pagewright.publications
  for each row execute function pagewright.check_paid_publication();

create or replace function pagewright.check_video_page()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner_plan text;
begin
  if new.type <> 'video' then return new; end if;
  -- Saving a new page order inserts copies of the pages before the old ones are removed, so a
  -- video that is already in this publication is always allowed.
  if exists (
    select 1 from pagewright.pages p2
     where p2.publication_id = new.publication_id and p2.type = 'video' and p2.path = new.path
  ) then
    return new;
  end if;
  select pr.plan into owner_plan
    from pagewright.publications p join pagewright.profiles pr on pr.id = p.owner
   where p.id = new.publication_id;
  if coalesce(owner_plan, 'free') not in ('starter', 'pro', 'team') then
    raise exception 'Video comes with the Starter plan.'
      using errcode = 'P0001', hint = 'pagewright_plan';
  end if;
  return new;
end;
$$;
revoke all on function pagewright.check_video_page() from public;

drop trigger if exists pages_video_plan on pagewright.pages;
create trigger pages_video_plan
  before insert or update of type, path, publication_id on pagewright.pages
  for each row execute function pagewright.check_video_page();

notify pgrst, 'reload schema';
