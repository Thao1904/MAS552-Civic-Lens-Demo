-- Civic Lens feedback on proposals: one reaction per person, and comments.
-- Run once in the SQL Editor, after proposals.sql. Feedback is visible only while its object is
-- published: unpublishing hides it, and publishing again brings it back.

create table public.reactions (
  object_id  uuid not null references public.objects(id) on delete cascade,
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  kind       text not null check (kind in ('like', 'dislike', 'love', 'question')),
  created_at timestamptz not null default now(),
  primary key (object_id, user_id)  -- one reaction per person per proposal
);

create table public.comments (
  id         uuid primary key default gen_random_uuid(),
  object_id  uuid not null references public.objects(id) on delete cascade,
  author_id  uuid not null default auth.uid() references auth.users(id) on delete cascade,
  body       text not null check (char_length(body) between 1 and 500),
  created_at timestamptz not null default now()
);
create index on public.comments (object_id);

-- Whether an object is published. security definer lets the policies below check the object
-- even when its row is hidden from the user.
create function public.is_common(obj uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from objects where id = obj and layer = 'common')
$$;

alter table public.reactions enable row level security;
create policy "read reactions on common" on public.reactions for select to authenticated
  using (public.is_common(object_id));
create policy "react on common" on public.reactions for insert to authenticated
  with check (user_id = auth.uid() and public.is_common(object_id));
create policy "change own reaction" on public.reactions for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and public.is_common(object_id));
create policy "remove own reaction" on public.reactions for delete to authenticated
  using (user_id = auth.uid());

alter table public.comments enable row level security;
create policy "read comments on common" on public.comments for select to authenticated
  using (public.is_common(object_id));
create policy "comment on common" on public.comments for insert to authenticated
  with check (author_id = auth.uid() and public.is_common(object_id));
-- Authors delete their own comments; a proposal's owner can delete any comment on it
create policy "delete comment" on public.comments for delete to authenticated using (
  author_id = auth.uid()
  or exists (select 1 from public.objects o where o.id = object_id and o.owner_id = auth.uid())
);

-- Live updates for an open info panel. With row-level security on, a delete event carries only
-- the primary key, which is enough: (object_id, user_id) for reactions, id for comments.
alter publication supabase_realtime add table public.reactions;
alter publication supabase_realtime add table public.comments;
