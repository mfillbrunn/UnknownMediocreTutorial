-- Unstruck accounts (optional sign-in). Run once in Supabase: SQL Editor -> New query -> paste -> Run.
-- Safe to run again.

-- A username for each account (also their leaderboard name).
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null check (username ~ '^[A-Za-z0-9_]{3,16}$'),
  created_at timestamptz not null default now()
);
create unique index if not exists profiles_username_lower on public.profiles (lower(username));

-- Each account's saved progress: the game's saved keys (streak, stats, badges...).
create table if not exists public.saves (
  user_id uuid primary key references auth.users (id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  days integer not null default 0, -- days played (for your own overview)
  updated_at timestamptz not null default now()
);

-- Row-level security: each player can only see and change their own rows.
alter table public.profiles enable row level security;
alter table public.saves enable row level security;

drop policy if exists "own profile: read" on public.profiles;
drop policy if exists "own profile: create" on public.profiles;
drop policy if exists "own profile: change" on public.profiles;
create policy "own profile: read" on public.profiles for select to authenticated using (auth.uid() = id);
create policy "own profile: create" on public.profiles for insert to authenticated with check (auth.uid() = id);
create policy "own profile: change" on public.profiles for update to authenticated using (auth.uid() = id) with check (auth.uid() = id);

drop policy if exists "own save" on public.saves;
create policy "own save" on public.saves for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

grant select, insert, update on public.profiles to authenticated;
grant select, insert, update on public.saves to authenticated;

-- For you: accounts at a glance (Table Editor or SQL: select * from public.accounts_overview;).
-- Only reachable with your dashboard access, not from the game.
create or replace view public.accounts_overview with (security_invoker = true) as
  select p.username, p.created_at, s.days, s.updated_at as last_saved
  from public.profiles p left join public.saves s on s.user_id = p.id
  order by p.created_at desc;
revoke all on public.accounts_overview from anon, authenticated;
