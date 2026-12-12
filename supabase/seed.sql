-- Local-only sample sources for `pnpm scout`. Loaded by `supabase db reset`
-- (see [db.seed] in config.toml) or by hand with
-- `supabase db query --local --file supabase/seed.sql`. Never applied to production.
insert into public.ingestion_sources (id, name, url, defaults, notes)
values
  (
    'south-berwick-library',
    'South Berwick Public Library',
    'https://southberwickmaine.org/library/calendar.php',
    '{
      "town": "south-berwick",
      "venue_name": "South Berwick Public Library",
      "address": "27 Young Street",
      "category": "Educational",
      "is_free": true,
      "indoor_outdoor": "indoor"
    }'::jsonb,
    'Revize calendar; the scout reads the JSON feed behind the page. Adult programs will show up too — reject them in review.'
  )
on conflict (id) do nothing;
