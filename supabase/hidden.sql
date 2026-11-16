-- Civic Lens personal hiding: proposals a user chose not to see. It changes only what that
-- user sees, and follows their account to other devices. Run once in the SQL Editor, after
-- activity.sql.
--
-- A hide stays when its object is unpublished and published again (it is the same object), so
-- a proposal doesn't come back on its own; the activity feed still announces it.

create table public.hidden_objects (
  user_id   uuid not null default auth.uid() references auth.users(id) on delete cascade,
  object_id uuid not null references public.objects(id) on delete cascade,
  primary key (user_id, object_id)
);

-- Each user reads and changes only their own hides
alter table public.hidden_objects enable row level security;
create policy "own hidden" on public.hidden_objects for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
