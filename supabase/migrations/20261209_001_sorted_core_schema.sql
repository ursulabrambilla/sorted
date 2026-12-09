-- Sorted core schema. Applied identically to sorted (production) and sorted-sandbox.
-- ============ TABLES ============
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 40),
  interests text[] not null default '{}',
  prefs jsonb not null default '{}'::jsonb,          -- style, brands, sizes, wish, has, food, noeat, travel
  shops text[] not null default '{}',                -- preferred shop domains
  updated_at timestamptz not null default now()
);

create table public.plans (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('trip','gift','night','order','poll','other')),
  title text not null check (char_length(title) between 1 and 80),
  details text not null default '' check (char_length(details) <= 300),
  organizer_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  recipient_id uuid references auth.users(id) on delete set null,   -- gift: hidden from this person
  recipient_name text check (char_length(recipient_name) <= 40),
  event_date date,
  poll_options text[] check (poll_options is null or array_length(poll_options,1) between 2 and 10),
  share_code text not null unique default encode(extensions.gen_random_bytes(8),'hex'),
  generation int not null default 0,                -- bumped each time Claude regenerates proposals
  created_at timestamptz not null default now()
);

create table public.plan_members (
  plan_id uuid not null references public.plans(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (plan_id, user_id)
);
create index plan_members_user_idx on public.plan_members(user_id);

-- Private answers: only the author can read them; the server (service role) reads them for Claude.
create table public.answers (
  plan_id uuid not null references public.plans(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  budget numeric(10,2) check (budget >= 0),
  timing text not null default '' check (char_length(timing) <= 300),
  wants text not null default '' check (char_length(wants) <= 1000),
  avoid text not null default '' check (char_length(avoid) <= 1000),
  can_handle boolean not null default false,
  transcript text check (char_length(transcript) <= 4000),   -- raw voice answer, if spoken
  updated_at timestamptz not null default now(),
  primary key (plan_id, user_id)
);

-- Claude's output, one row per generation. Written only by the server.
create table public.proposals (
  plan_id uuid not null references public.plans(id) on delete cascade,
  generation int not null,
  payload jsonb not null,
  created_at timestamptz not null default now(),
  primary key (plan_id, generation)
);

create table public.votes (
  plan_id uuid not null references public.plans(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  generation int not null,
  option_index int not null check (option_index between 0 and 9),
  voted_at timestamptz not null default now(),
  primary key (plan_id, user_id)
);

-- The shared pot for a gift: opened by close_vote(), filled by each member.
create table public.pots (
  plan_id uuid primary key references public.plans(id) on delete cascade,
  generation int not null,
  winner_index int not null,
  total numeric(10,2) check (total >= 0),
  payment_link text check (payment_link ~ '^https://'),
  bought_at timestamptz
);

create table public.payments (
  plan_id uuid not null references public.plans(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  generation int not null,
  marked_at timestamptz not null default now(),
  primary key (plan_id, user_id)
);

-- ============ HELPERS ============
create or replace function public.is_member(p uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.plan_members m where m.plan_id = p and m.user_id = auth.uid());
$$;

create or replace function public.is_organizer(p uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.plans x where x.id = p and x.organizer_id = auth.uid());
$$;

create or replace function public.shares_plan(other uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.plan_members a
    join public.plan_members b on a.plan_id = b.plan_id
    where a.user_id = auth.uid() and b.user_id = other);
$$;

create or replace function public.current_generation(p uuid) returns int
language sql stable security definer set search_path = '' as $$
  select x.generation from public.plans x
  where x.id = p
    and exists (select 1 from public.plan_members m where m.plan_id = p and m.user_id = auth.uid());
$$;

-- Organizer becomes a member automatically
create or replace function public.add_organizer_member() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.plan_members(plan_id, user_id) values (new.id, new.organizer_id) on conflict do nothing;
  return new;
end $$;
create trigger plans_add_organizer after insert on public.plans
for each row execute function public.add_organizer_member();

-- Join via the WhatsApp link. The gift recipient can never join her own gift plan.
create or replace function public.join_plan(p_code text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_plan public.plans;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  select * into v_plan from public.plans where share_code = p_code;
  if not found then raise exception 'plan not found'; end if;
  if v_plan.recipient_id = auth.uid() then raise exception 'plan not found'; end if;
  insert into public.plan_members(plan_id, user_id) values (v_plan.id, auth.uid()) on conflict do nothing;
  return v_plan.id;
end $$;

-- Who has answered / voted / paid, without exposing any answer content
create or replace function public.plan_status(p uuid)
returns table(user_id uuid, display_name text, answered boolean, voted boolean, paid boolean)
language sql stable security definer set search_path = '' as $$
  select m.user_id,
         coalesce(pr.display_name, 'Someone'),
         exists (select 1 from public.answers a where a.plan_id = p and a.user_id = m.user_id),
         exists (select 1 from public.votes v join public.plans x on x.id = v.plan_id
                 where v.plan_id = p and v.user_id = m.user_id and v.generation = x.generation),
         exists (select 1 from public.payments y join public.pots t on t.plan_id = y.plan_id
                 where y.plan_id = p and y.user_id = m.user_id and y.generation = t.generation)
  from public.plan_members m
  left join public.profiles pr on pr.id = m.user_id
  where m.plan_id = p and public.is_member(p);
$$;

-- Lock the winner: when everyone has voted (anyone may call), or earlier by the organizer.
create or replace function public.close_vote(p uuid) returns int
language plpgsql security definer set search_path = '' as $$
declare v_gen int; v_members int; v_votes int; v_winner int; v_total numeric;
begin
  if not public.is_member(p) then raise exception 'not a member'; end if;
  select generation into v_gen from public.plans where id = p;
  if v_gen = 0 then raise exception 'no proposals yet'; end if;
  if exists (select 1 from public.pots where plan_id = p and generation = v_gen) then
    return (select winner_index from public.pots where plan_id = p);
  end if;
  select count(*) into v_members from public.plan_members where plan_id = p;
  select count(*) into v_votes from public.votes where plan_id = p and generation = v_gen;
  if v_votes = 0 then return null; end if;
  if v_votes < v_members and not public.is_organizer(p) then return null; end if;
  select option_index into v_winner from public.votes
   where plan_id = p and generation = v_gen
   group by option_index order by count(*) desc, option_index asc limit 1;
  select nullif(payload->'options'->v_winner->>'price','')::numeric into v_total
    from public.proposals where plan_id = p and generation = v_gen;
  insert into public.pots(plan_id, generation, winner_index, total, payment_link, bought_at)
  values (p, v_gen, v_winner, v_total, null, null)
  on conflict (plan_id) do update set generation = excluded.generation, winner_index = excluded.winner_index,
    total = excluded.total, payment_link = null, bought_at = null;
  return v_winner;
end $$;

-- ============ RLS ============
alter table public.profiles enable row level security;
alter table public.plans enable row level security;
alter table public.plan_members enable row level security;
alter table public.answers enable row level security;
alter table public.proposals enable row level security;
alter table public.votes enable row level security;
alter table public.pots enable row level security;
alter table public.payments enable row level security;

create policy "profiles: me and people I plan with" on public.profiles for select to authenticated
  using (id = auth.uid() or public.shares_plan(id));
create policy "profiles: insert mine" on public.profiles for insert to authenticated with check (id = auth.uid());
create policy "profiles: update mine" on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

create policy "plans: members, never the gift recipient" on public.plans for select to authenticated
  using (public.is_member(id) and (recipient_id is null or recipient_id <> auth.uid()));
create policy "plans: create as organizer" on public.plans for insert to authenticated with check (organizer_id = auth.uid());
create policy "plans: organizer edits" on public.plans for update to authenticated using (organizer_id = auth.uid()) with check (organizer_id = auth.uid());
create policy "plans: organizer deletes" on public.plans for delete to authenticated using (organizer_id = auth.uid());

create policy "members: see co-members" on public.plan_members for select to authenticated using (public.is_member(plan_id));
create policy "members: leave" on public.plan_members for delete to authenticated using (user_id = auth.uid());

create policy "answers: only mine" on public.answers for select to authenticated using (user_id = auth.uid());
create policy "answers: insert mine" on public.answers for insert to authenticated with check (user_id = auth.uid() and public.is_member(plan_id));
create policy "answers: update mine" on public.answers for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

create policy "proposals: members read" on public.proposals for select to authenticated using (public.is_member(plan_id));

create policy "votes: members read" on public.votes for select to authenticated using (public.is_member(plan_id));
create policy "votes: insert mine on current proposals" on public.votes for insert to authenticated
  with check (user_id = auth.uid() and public.is_member(plan_id) and generation = public.current_generation(plan_id)
              and not exists (select 1 from public.pots t where t.plan_id = votes.plan_id and t.generation = votes.generation));
create policy "votes: change mine while open" on public.votes for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and generation = public.current_generation(plan_id)
              and not exists (select 1 from public.pots t where t.plan_id = votes.plan_id and t.generation = votes.generation));

create policy "pots: members read" on public.pots for select to authenticated using (public.is_member(plan_id));
create policy "pots: organizer fills in" on public.pots for update to authenticated using (public.is_organizer(plan_id)) with check (public.is_organizer(plan_id));
revoke update on public.pots from authenticated, anon;
grant update (total, payment_link, bought_at) on public.pots to authenticated;

create policy "payments: members read" on public.payments for select to authenticated using (public.is_member(plan_id));
create policy "payments: mark mine" on public.payments for insert to authenticated with check (user_id = auth.uid() and public.is_member(plan_id));
create policy "payments: unmark mine" on public.payments for delete to authenticated using (user_id = auth.uid());

-- Function access: signed-in users only (anonymous sign-ins count as signed in)
revoke execute on function public.join_plan(text), public.plan_status(uuid), public.close_vote(uuid),
  public.is_member(uuid), public.is_organizer(uuid), public.shares_plan(uuid), public.current_generation(uuid)
  from public, anon;
grant execute on function public.join_plan(text), public.plan_status(uuid), public.close_vote(uuid),
  public.is_member(uuid), public.is_organizer(uuid), public.shares_plan(uuid), public.current_generation(uuid)
  to authenticated;
revoke execute on function public.add_organizer_member() from public, anon, authenticated;
