-- Civic Lens facade materials: an edit row can also change a building's walls to another
-- material (src/facade-textures.js). Run once in the SQL Editor, after edits.sql.
--
--   texture   the facade material's name, e.g. 'brick' or 'glass', or null to keep the
--             building's own facade

alter table public.objects
  add column texture text check (texture ~ '^[a-z]{1,20}$');
