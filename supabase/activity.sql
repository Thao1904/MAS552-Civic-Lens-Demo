-- Civic Lens activity feed: what happens in the common layer ("maria proposed a bench").
-- Run once in the SQL Editor, after notifications.sql. Private work and gumball moves never
-- appear; only these do:
--   publish   an object becomes common
--   update    its owner changes a published object's label or reason
--   unpublish a published object goes private again or is deleted (shown as "removed")
--   comment   someone comments on a proposal

create table public.activity (
  id         uuid primary key default gen_random_uuid(),
  site_id    text not null,
  actor_id   uuid references auth.users(id) on delete set null,
  actor_name text,  -- the username at the time, so old events still read right
  kind       text not null check (kind in ('publish', 'update', 'unpublish', 'comment')),
  object_id  uuid,  -- no foreign key, so events outlive their object
  label      text,
  created_at timestamptz not null default now()
);
create index on public.activity (site_id, created_at desc);

-- Everyone reads the feed. There is no insert policy: rows come only from the triggers below,
-- so a phone can't fake an event.
alter table public.activity enable row level security;
create policy "activity readable" on public.activity for select to authenticated using (true);

create function public.log_activity(site text, actor uuid, kind text, object uuid, label text)
returns void language sql security definer set search_path = public as $$
  insert into activity (site_id, actor_id, actor_name, kind, object_id, label)
  values (site, actor, (select username from profiles where id = actor), kind, object, label)
$$;

-- Only owners change objects, so the owner is the actor
create function public.objects_activity() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  kind text;
begin
  if tg_op = 'INSERT' then
    if new.layer = 'common' then kind := 'publish'; end if;
  elsif tg_op = 'DELETE' then
    if old.layer = 'common' then kind := 'unpublish'; end if;
  elsif old.layer = 'private' and new.layer = 'common' then
    kind := 'publish';
  elsif old.layer = 'common' and new.layer = 'private' then
    kind := 'unpublish';
  elsif new.layer = 'common'
    and (new.label is distinct from old.label or new.reason is distinct from old.reason) then
    kind := 'update';
  end if;

  if kind is not null then
    if tg_op = 'DELETE' then
      perform log_activity(old.site_id, old.owner_id, kind, old.id, coalesce(old.label, old.prompt));
    else
      perform log_activity(new.site_id, new.owner_id, kind, new.id, coalesce(new.label, new.prompt));
    end if;
  end if;
  return null;
end $$;

create trigger objects_activity after insert or update or delete on public.objects
  for each row execute function public.objects_activity();

create function public.comments_activity() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform log_activity(o.site_id, new.author_id, 'comment', o.id, coalesce(o.label, o.prompt))
  from objects o where o.id = new.object_id;
  return null;
end $$;

create trigger comments_activity after insert on public.comments
  for each row execute function public.comments_activity();

-- New events reach every phone live
alter publication supabase_realtime add table public.activity;
