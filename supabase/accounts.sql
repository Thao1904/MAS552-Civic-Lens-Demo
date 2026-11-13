-- Civic Lens accounts: one profile per user, holding a username or a guest name.
-- Run once in the SQL Editor, after schema.sql. Also turn off Authentication → Sign In /
-- Providers → Email → "Confirm email": usernames sign in with a made-up address that gets no mail.

create table public.profiles (
  id         uuid primary key references auth.users(id) on delete cascade,
  username   text not null check (username ~ '^[A-Za-z0-9_-]{3,24}$'),
  is_guest   boolean not null default true,
  created_at timestamptz not null default now()
);
-- Case-insensitive: Alex and alex are the same name
create unique index profiles_username_lower on public.profiles (lower(username));

-- Names are public (they label objects, and the entry screen checks whether a name is free);
-- each user creates and changes only their own profile
alter table public.profiles enable row level security;
create policy "profiles readable" on public.profiles for select using (true);
create policy "insert own profile" on public.profiles for insert to authenticated
  with check (id = auth.uid());
create policy "update own profile" on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());
