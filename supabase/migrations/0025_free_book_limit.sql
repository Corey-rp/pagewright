-- Pagewright 0025: the Free plan holds up to 5 publications at a time.
--
-- Run this in the Supabase SQL Editor after 0024. Safe to run again. It adds one check inside the
-- pagewright schema and changes no data.
--
-- What people already have stays: an account that moves to Free with more than 5 publications keeps
-- them all, and can still edit them. It cannot add a new one until it has fewer than 5. Starter,
-- Pro and Team have no limit, and a book in a team library follows the team owner's plan.
-- If a Team plan ends, the team's books are its owner's, so they count for the owner.
-- Only published publications count, so an upload that broke off halfway never uses up a place.
--
-- The number is here (free_limit) and in js/config.js (FREE_BOOKS). Change both together.

create or replace function pagewright.check_free_book_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  free_limit constant integer := 5;
  owner_plan text;
begin
  -- Someone else's name as the owner: a team book, which follows the team, or an attempt that
  -- Row Level Security refuses right after this. Say nothing here about the other account.
  if new.owner is distinct from auth.uid() then return new; end if;
  -- An edit of a book that is already published, or one that does not publish it.
  if tg_op = 'UPDATE' and (old.status = 'published' or new.status <> 'published') then return new; end if;

  select pr.plan into owner_plan from pagewright.profiles pr where pr.id = new.owner;
  if coalesce(owner_plan, 'free') <> 'free' then return new; end if;

  -- One at a time per account, so two uploads that finish together cannot both take the last place.
  perform 1 from pagewright.profiles pr where pr.id = new.owner for no key update;
  if (select count(*) from pagewright.publications p
       where p.owner = new.owner and p.status = 'published') >= free_limit then
    raise exception 'The Free plan holds up to % publications at a time. Move to Starter for no limit, or delete some until you have fewer than %.', free_limit, free_limit
      using errcode = 'P0001', hint = 'pagewright_plan';
  end if;
  return new;
end;
$$;
revoke all on function pagewright.check_free_book_limit() from public;

drop trigger if exists publications_free_limit on pagewright.publications;
create trigger publications_free_limit
  before insert or update of status on pagewright.publications
  for each row execute function pagewright.check_free_book_limit();

notify pgrst, 'reload schema';

-- Should say: ready, 5 publications on Free
select 'ready, 5 publications on Free' as result
 where exists (select 1 from pg_trigger where tgname = 'publications_free_limit' and not tgisinternal);
