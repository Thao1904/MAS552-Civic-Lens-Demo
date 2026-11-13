-- Civic Lens notifications: a proposer hears when someone comments on their proposal.
-- Run once in the SQL Editor, after feedback.sql. Reactions don't notify (too noisy).

create table public.notifications (
  id           uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references auth.users(id) on delete cascade,
  actor_id     uuid references auth.users(id) on delete set null,
  object_id    uuid references public.objects(id) on delete cascade,
  kind         text not null check (kind in ('comment', 'reaction')),
  preview      text,  -- the first 80 characters of the comment
  read_at      timestamptz,
  created_at   timestamptz not null default now()
);
create index on public.notifications (recipient_id, created_at desc);

-- Each user reads and marks read only their own. There is no insert policy: rows come only
-- from the trigger below.
alter table public.notifications enable row level security;
create policy "read own notifications" on public.notifications for select to authenticated
  using (recipient_id = auth.uid());
create policy "mark own read" on public.notifications for update to authenticated
  using (recipient_id = auth.uid()) with check (recipient_id = auth.uid());

-- A comment notifies the proposal's owner, unless they wrote it. security definer lets the
-- trigger insert despite the missing insert policy.
create function public.notify_on_comment() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  owner uuid;
begin
  select owner_id into owner from objects where id = new.object_id;
  if owner is not null and owner <> new.author_id then
    insert into notifications (recipient_id, actor_id, object_id, kind, preview)
    values (owner, new.author_id, new.object_id, 'comment', left(new.body, 80));
  end if;
  return new;
end $$;

create trigger comments_notify after insert on public.comments
  for each row execute function public.notify_on_comment();

-- Live badge and toast while the proposer is in the app
alter publication supabase_realtime add table public.notifications;
