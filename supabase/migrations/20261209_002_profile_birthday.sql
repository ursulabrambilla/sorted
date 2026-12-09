-- Birthday as day and month only ("MM-DD"): no year, the app doesn't need anyone's age.
-- Visible under the same rule as the rest of the profile (you and people you share a plan with).
alter table public.profiles
  add column if not exists birthday_md text
  check (birthday_md is null or birthday_md ~ '^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$');
