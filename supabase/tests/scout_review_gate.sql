-- Verifies the scout review gate added in 20261204020000_create_ingestion_sources.sql:
-- pending series produce no occurrences, approved ones do, and rejecting an
-- approved series cancels its future occurrences.
do $$
declare
  v_source_id text := 'local-scout-gate-test';
  v_start_date date := current_date + 1;
  v_series_id uuid;
  v_count integer;
begin
  insert into public.ingestion_sources (id, name, url, defaults)
  values (
    v_source_id,
    'Scout gate test',
    'https://example.com/events',
    '{"town": "dover"}'::jsonb
  );

  insert into public.recurring_event_series (
    source_id, external_id, title, venue_name, city, state,
    latitude, longitude, category, source_name, source_url,
    recurrence_frequency, day_of_week, start_date, end_date,
    start_time, duration_minutes, review_status
  )
  values (
    v_source_id, 'weekly@test', 'Scout Gate Storytime', 'Test Library',
    'Dover', 'NH', 43.1979, -70.8737, 'Storytime', 'Test Library',
    'https://example.com/events', 'weekly',
    extract(isodow from v_start_date)::smallint, v_start_date,
    v_start_date + 21, '10:00:00', 30, 'pending_review'
  )
  returning id into v_series_id;

  perform public.generate_recurring_event_occurrences(60);
  select count(*) into v_count
  from public.events where recurring_series_id = v_series_id;
  if v_count <> 0 then
    raise exception 'Pending series generated % occurrences; expected 0', v_count;
  end if;

  update public.recurring_event_series
  set review_status = 'approved' where id = v_series_id;
  perform public.generate_recurring_event_occurrences(60);
  select count(*) into v_count
  from public.events
  where recurring_series_id = v_series_id and status = 'published';
  if v_count <> 4 then
    raise exception 'Approved series generated % published occurrences; expected 4', v_count;
  end if;

  update public.recurring_event_series
  set review_status = 'rejected' where id = v_series_id;
  perform public.generate_recurring_event_occurrences(60);
  if exists (
    select 1 from public.events
    where recurring_series_id = v_series_id and status = 'published'
  ) then
    raise exception 'Rejected series still has published future occurrences';
  end if;

  insert into public.ingestion_runs (source_id, status, finished_at)
  values (v_source_id, 'ok', now());

  delete from public.events where recurring_series_id = v_series_id;
  delete from public.recurring_event_series where id = v_series_id;
  delete from public.ingestion_sources where id = v_source_id; -- cascades to runs
end;
$$;
