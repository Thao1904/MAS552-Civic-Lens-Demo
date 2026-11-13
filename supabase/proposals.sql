-- Civic Lens proposals: a published object carries a short label ("bench") and an optional
-- reason ("There is no shade here."), and the time it was published.
-- Run once in the SQL Editor, after accounts.sql.

alter table public.objects
  add column label        text check (char_length(label) between 1 and 40),
  add column reason       text check (char_length(reason) <= 280),
  add column published_at timestamptz;

-- The database stamps the publish time, so every phone shows the same "published 5 minutes
-- ago", and clears it on unpublish. Only updates that set the layer fire this; drags don't.
create function public.stamp_published_at() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.layer = 'common' and old.layer = 'private' then
    new.published_at := now();
  elsif new.layer = 'private' then
    new.published_at := null;
  end if;
  return new;
end $$;

create trigger objects_published_at before update of layer on public.objects
  for each row execute function public.stamp_published_at();
