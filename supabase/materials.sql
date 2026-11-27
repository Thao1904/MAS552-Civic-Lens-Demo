-- Civic Lens custom facade materials: a material described in words is saved as a small recipe
-- (src/facade-textures.js) in the edit row, with texture = 'custom'. Run once in the SQL
-- Editor, after textures.sql.
--
--   material  the recipe as JSON (pattern, colours, windows, weathering), or null

alter table public.objects
  add column material jsonb check (
    material is null or (jsonb_typeof(material) = 'object' and octet_length(material::text) <= 2000)
  );
