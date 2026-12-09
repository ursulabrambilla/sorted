-- "Coming up" birthdays: is someone already organising a gift for this friend?
-- Lets a friend join the existing gift instead of starting a second one.
-- Never answers for the recipient herself. Only returns plans whose organiser is someone
-- the caller already shares a plan with, and only if the caller also shares a plan with the recipient.
create or replace function public.gift_plans_for(r uuid)
returns table(plan_id uuid, title text, organizer_name text, share_code text, event_date date, am_member boolean)
language sql stable security definer set search_path = '' as $$
  select x.id, x.title, coalesce(o.display_name, 'Someone'), x.share_code, x.event_date,
         exists (select 1 from public.plan_members m where m.plan_id = x.id and m.user_id = auth.uid())
  from public.plans x
  left join public.profiles o on o.id = x.organizer_id
  where auth.uid() is not null
    and r <> auth.uid()
    and x.kind = 'gift'
    and x.recipient_id = r
    and (x.event_date is null or x.event_date >= current_date - 1)
    and public.shares_plan(r)
    and (x.organizer_id = auth.uid() or public.shares_plan(x.organizer_id))
  order by x.created_at;
$$;
revoke execute on function public.gift_plans_for(uuid) from public, anon;
grant execute on function public.gift_plans_for(uuid) to authenticated;
