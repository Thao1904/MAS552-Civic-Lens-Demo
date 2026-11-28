-- Civic Lens circled notes: someone draws a loop around part of the city and writes a comment.
-- A note is a row in public.objects like a placed object or an edit, so publishing, reactions,
-- comments, notifications, the activity feed and the proposals list work for it unchanged.
-- Run once in the SQL Editor, after materials.sql.
--
--   kind      'note'
--   label     what was circled, e.g. 'note on the bench and 2 trees'
--   reason    the comment
--   pos_x/y/z the middle of the loop, in site meters, so flying to it and the site plan work
--   shape     {"view", "stroke", "targets", "pin"}: where the author stood, the stroke
--             (directions from that view), what was inside it, and the pin's height

alter table public.objects
  add column shape jsonb check (
    shape is null or (jsonb_typeof(shape) = 'object' and octet_length(shape::text) <= 6000)
  );

-- 'note' joins the kinds; edits.sql named neither check, so Postgres called the first
-- objects_kind_check
alter table public.objects drop constraint objects_kind_check;
alter table public.objects add constraint objects_kind_check
  check (kind in ('object', 'edit', 'note'));

alter table public.objects drop constraint objects_kind_fields;
alter table public.objects add constraint objects_kind_fields check (
  (kind = 'object' and model_url is not null) or
  (kind = 'edit' and target is not null) or
  (kind = 'note' and shape is not null)
);
