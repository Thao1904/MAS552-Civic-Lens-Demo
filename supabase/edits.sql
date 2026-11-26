-- Civic Lens building edits: a proposed change to an existing building (its colour and height)
-- is a row in public.objects like a placed object, so publishing, reactions, comments,
-- notifications, the activity feed and the proposals list work for it unchanged.
-- Run once in the SQL Editor, after hidden.sql.
--
--   kind      'object' (a placed model, as before) or 'edit' (a change to a building)
--   target    the building's node name in the city model, e.g. 'Bldg_573-1'
--   color     the proposed colour as '#rrggbb', or null to keep the building's own
--   height_m  for an edit: the proposed height above the building's base, in meters
--   pos_x/z   for an edit: the building's center, so flying to it and the site plan work

alter table public.objects
  add column kind   text not null default 'object' check (kind in ('object', 'edit')),
  add column target text check (char_length(target) <= 80),
  add column color  text check (color ~ '^#[0-9a-f]{6}$'),
  alter column model_url drop not null;

alter table public.objects add constraint objects_kind_fields check (
  (kind = 'object' and model_url is not null) or (kind = 'edit' and target is not null)
);
