-- Circles: a friend group joined once with one link. Everyone in a circle sees each other's
-- name, birthday and taste profile, so "Coming up" birthdays work before any gift exists.
-- Budgets and answers stay private (unchanged), and the gift recipient still can't see her plan.

create table public.circles (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null unique references public.profiles(id) on delete cascade,
  code text not null unique default encode(extensions.gen_random_bytes(8),'hex'),
  created_at timestamptz not null default now()
);
create table public.circle_members (
  circle_id uuid not null references public.circles(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (circle_id, user_id)
);
create index circle_members_user on public.circle_members(user_id);
alter table public.circles enable row level security;
alter table public.circle_members enable row level security;
-- No direct table access: everything goes through the functions below.

create or replace function public.in_circle_with(other uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.circle_members a
    join public.circle_members b on a.circle_id = b.circle_id
    where a.user_id = auth.uid() and b.user_id = other);
$$;

-- "Friends" = share a gift or share a circle.
create or replace function public.knows(other uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.shares_plan(other) or public.in_circle_with(other);
$$;

-- Internal: get or create a user's own circle.
create or replace function public.circle_of(u uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v uuid;
begin
  select id into v from public.circles where owner_id = u;
  if v is null then
    insert into public.circles(owner_id) values (u) on conflict (owner_id) do nothing;
    select id into v from public.circles where owner_id = u;
    insert into public.circle_members(circle_id, user_id) values (v, u) on conflict do nothing;
  end if;
  return v;
end $$;

-- My invite code (creates my circle the first time).
create or replace function public.my_circle() returns text
language sql security definer set search_path = '' as $$
  select c.code from public.circles c where c.id = public.circle_of(auth.uid());
$$;

-- Join a circle by code. Returns the owner's name, or null if the code is unknown.
create or replace function public.join_circle(p_code text) returns text
language plpgsql security definer set search_path = '' as $$
declare v public.circles; n text;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  select * into v from public.circles where code = p_code;
  if v.id is null then return null; end if;
  insert into public.circle_members(circle_id, user_id) values (v.id, auth.uid()) on conflict do nothing;
  select display_name into n from public.profiles where id = v.owner_id;
  return coalesce(n, 'your friend');
end $$;

-- People in my circles (name only), for the "Your circle" box.
create or replace function public.circle_people() returns table(id uuid, display_name text)
language sql stable security definer set search_path = '' as $$
  select distinct p.id, p.display_name
  from public.circle_members a
  join public.circle_members b on a.circle_id = b.circle_id
  join public.profiles p on p.id = b.user_id
  where a.user_id = auth.uid() and b.user_id <> auth.uid()
  order by p.display_name;
$$;

-- Whoever joins a gift also joins the organiser's circle.
create or replace function public.member_joins_circle() returns trigger
language plpgsql security definer set search_path = '' as $$
declare o uuid;
begin
  select organizer_id into o from public.plans where id = new.plan_id;
  if o is not null and o <> new.user_id then
    insert into public.circle_members(circle_id, user_id) values (public.circle_of(o), new.user_id) on conflict do nothing;
  end if;
  return new;
end $$;
create trigger plan_member_joins_circle after insert on public.plan_members
  for each row execute function public.member_joins_circle();

-- Profiles: visible to me and to people I know (gift or circle).
drop policy "profiles: me and people I plan with" on public.profiles;
create policy "profiles: me and people I know" on public.profiles for select to authenticated
  using (id = auth.uid() or public.knows(id));

-- "Coming up": same rule as before, with circles counting as knowing someone.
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
    and public.knows(r)
    and (x.organizer_id = auth.uid() or public.knows(x.organizer_id))
  order by x.created_at;
$$;

revoke execute on function public.in_circle_with(uuid), public.knows(uuid), public.circle_of(uuid),
  public.my_circle(), public.join_circle(text), public.circle_people(), public.member_joins_circle() from public, anon;
revoke execute on function public.circle_of(uuid), public.member_joins_circle() from authenticated;
grant execute on function public.in_circle_with(uuid), public.knows(uuid), public.my_circle(),
  public.join_circle(text), public.circle_people() to authenticated;
