-- Local-only sample sources for `pnpm scout`. Loaded by `supabase db reset`
-- (see [db.seed] in config.toml) or by hand with
-- `supabase db query --local --file supabase/seed.sql`. Never applied to production.
insert into public.ingestion_sources (id, name, url, defaults, title_filters, notes)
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
    null,
    'Revize calendar; the scout reads the JSON feed behind the page. Adult programs will show up too — reject them in review.'
  ),
  (
    'dover-public-library',
    'Dover Public Library',
    'https://dovernh.assabetinteractive.com/calendar/upcoming-events.ics',
    '{
      "town": "dover",
      "venue_name": "Dover Public Library",
      "address": "73 Locust Street",
      "category": "Educational",
      "is_free": true,
      "indoor_outdoor": "indoor"
    }'::jsonb,
    array['storytime', 'story time', 'baby', 'toddler', 'preschool', 'kids', 'family',
          'lego', 'craft', 'stem', 'playgroup', 'tummy time', 'teen'],
    'Assabet Interactive calendar; robots.txt allows it. Feed lists the next ~30 days as dated events (storytimes are not RRULEs), so expect a handful of new items every week.'
  )
on conflict (id) do nothing;

