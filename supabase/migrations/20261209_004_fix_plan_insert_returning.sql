-- Fix: creating a plan failed with "new row violates row-level security policy for table plans".
-- INSERT ... RETURNING must pass the SELECT policy, but the organiser only becomes a member in an
-- AFTER INSERT trigger, which the check doesn't see yet. The organiser can always see her own plans.
drop policy if exists "plans: members, never the gift recipient" on public.plans;
create policy "plans: organiser or members, never the gift recipient" on public.plans for select to authenticated
  using (
    organizer_id = auth.uid()
    or (public.is_member(id) and (recipient_id is null or recipient_id <> auth.uid()))
  );
