-- Pagewright 0007: the Starter plan.
--
-- Run after 0006_visibility.sql, in the SQL Editor of the project that holds the "pagewright"
-- schema. Safe to run more than once. Changes nothing outside the "pagewright" schema.
--
-- Plans are now free, starter, pro and team. Unlisted publications need Starter or above;
-- private ones need Pro or Team. Making a publication public is always allowed.

alter table pagewright.profiles drop constraint if exists profiles_plan_check;
alter table pagewright.profiles
  add constraint profiles_plan_check check (plan in ('free', 'starter', 'pro', 'team'));

create or replace function pagewright.check_visibility_plan()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner_plan text;
begin
  if new.visibility = 'public'
     or (tg_op = 'UPDATE' and new.visibility is not distinct from old.visibility) then
    return new;
  end if;
  select pr.plan into owner_plan from pagewright.profiles pr where pr.id = new.owner;
  if new.visibility = 'unlisted' and coalesce(owner_plan, 'free') not in ('starter', 'pro', 'team') then
    raise exception 'Unlisted publications come with the Starter plan.'
      using errcode = 'P0001', hint = 'pagewright_plan';
  end if;
  if new.visibility = 'private' and coalesce(owner_plan, 'free') not in ('pro', 'team') then
    raise exception 'Private publications come with the Pro plan.'
      using errcode = 'P0001', hint = 'pagewright_plan';
  end if;
  return new;
end;
$$;

revoke all on function pagewright.check_visibility_plan() from public;

notify pgrst, 'reload schema';
