-- Config-driven event sources scanned nightly by `pnpm scout`.
-- Add a row per venue/calendar URL; the scout detects whether it is an ICS
-- feed, a page that links to one, a page with schema.org Event JSON-LD, or a
-- plain HTML page that can only be change-detected.
create table public.ingestion_sources (
  id text primary key check (id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name text not null,
  url text not null check (url ~ '^https://'),
  kind text not null default 'auto'
    check (kind in ('auto', 'ics', 'jsonld', 'html')),
  -- Venue defaults applied to every imported event. Known keys:
  --   town (slug from lib/geo/towns.ts, supplies city/state/lat/lng),
  --   venue_name, address, latitude, longitude, category, is_free,
  --   indoor_outdoor, min_age, max_age, registration_required, time_zone
  defaults jsonb not null default '{}'::jsonb,
  -- Optional: only import events whose title matches one of these
  -- case-insensitive substrings. Null imports everything.
  title_filters text[],
  enabled boolean not null default true,
  notes text,
  last_fetched_at timestamptz,
  last_content_hash text,
  last_status text
    check (
      last_status is null
      or last_status in ('ok', 'changed', 'blocked_by_robots', 'error')
    ),
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.ingestion_runs (
  id uuid primary key default gen_random_uuid(),
  source_id text not null
    references public.ingestion_sources (id) on delete cascade,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'running'
    check (status in ('running', 'ok', 'changed', 'blocked_by_robots', 'error')),
  detected_kind text,
  series_new integer not null default 0,
  series_updated integer not null default 0,
  events_new integer not null default 0,
  events_updated integer not null default 0,
  warnings jsonb not null default '[]'::jsonb,
  error text
);

create index ingestion_runs_source_started_idx
  on public.ingestion_runs (source_id, started_at desc);

create function public.set_ingestion_sources_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger ingestion_sources_set_updated_at
before update on public.ingestion_sources
for each row
execute function public.set_ingestion_sources_updated_at();

alter table public.ingestion_sources enable row level security;
alter table public.ingestion_runs enable row level security;
revoke all on table public.ingestion_sources from public, anon, authenticated;
revoke all on table public.ingestion_runs from public, anon, authenticated;
grant all on table public.ingestion_sources to service_role;
grant all on table public.ingestion_runs to service_role;

-- Scouted series wait for a human before generating occurrences.
-- Existing rows (manual or imported by the library scripts) stay approved.
alter table public.recurring_event_series
  add column review_status text not null default 'approved'
    check (review_status in ('pending_review', 'approved', 'rejected'));

create index recurring_event_series_review_status_idx
  on public.recurring_event_series (review_status)
  where review_status <> 'approved';

create index events_status_idx
  on public.events (status)
  where status <> 'published';

-- Same generator as before, but only approved series produce occurrences and
-- a series that is rejected after approval has its future occurrences cancelled.
create or replace function public.generate_recurring_event_occurrences(p_days_ahead integer default 365)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_series public.recurring_event_series%rowtype;
  v_today date;
  v_horizon_end date;
  v_occurrence_date date;
  v_from_date date;
  v_to_date date;
  v_inserted_count integer := 0;
  v_row_count integer;
begin
  if p_days_ahead is null or p_days_ahead < 1 or p_days_ahead > 730 then
    raise exception 'p_days_ahead must be between 1 and 730';
  end if;

  for v_series in
    select *
    from public.recurring_event_series
  loop
    v_today := (now() at time zone v_series.time_zone)::date;
    v_horizon_end := v_today + p_days_ahead;
    v_from_date := greatest(v_series.start_date, v_today);
    v_to_date := least(coalesce(v_series.end_date, v_horizon_end), v_horizon_end);

    if v_series.is_active
      and v_series.review_status = 'approved'
      and v_from_date <= v_to_date
    then
      for v_occurrence_date in
        select dates.occurrence_date::date
        from pg_catalog.generate_series(
          v_from_date::timestamp,
          v_to_date::timestamp,
          interval '1 day'
        ) as dates(occurrence_date)
        where
          (
            v_series.recurrence_frequency = 'weekly'
            and extract(isodow from dates.occurrence_date) = v_series.day_of_week
          )
          or
          (
            v_series.recurrence_frequency = 'monthly'
            and extract(day from dates.occurrence_date) = v_series.day_of_month
          )
      loop
        insert into public.events (
          title,
          description,
          venue_name,
          address,
          city,
          state,
          latitude,
          longitude,
          start_datetime,
          end_datetime,
          min_age,
          max_age,
          price_min,
          price_max,
          is_free,
          indoor_outdoor,
          category,
          registration_required,
          registration_url,
          image_url,
          source_name,
          source_url,
          last_verified_at,
          status,
          recurring_series_id,
          recurrence_date
        )
        values (
          v_series.title,
          v_series.description,
          v_series.venue_name,
          v_series.address,
          v_series.city,
          v_series.state,
          v_series.latitude,
          v_series.longitude,
          (v_occurrence_date + v_series.start_time) at time zone v_series.time_zone,
          (
            v_occurrence_date
            + v_series.start_time
            + pg_catalog.make_interval(mins => v_series.duration_minutes)
          ) at time zone v_series.time_zone,
          v_series.min_age,
          v_series.max_age,
          v_series.price_min,
          v_series.price_max,
          v_series.is_free,
          v_series.indoor_outdoor,
          v_series.category,
          v_series.registration_required,
          v_series.registration_url,
          v_series.image_url,
          v_series.source_name,
          v_series.source_url,
          now(),
          case
            when exists (
              select 1
              from public.recurring_event_exceptions as exception
              where exception.series_id = v_series.id
                and exception.occurrence_date = v_occurrence_date
            ) then 'cancelled'
            else 'published'
          end,
          v_series.id,
          v_occurrence_date
        )
        on conflict (recurring_series_id, recurrence_date) do update
        set
          title = excluded.title,
          description = excluded.description,
          venue_name = excluded.venue_name,
          address = excluded.address,
          city = excluded.city,
          state = excluded.state,
          latitude = excluded.latitude,
          longitude = excluded.longitude,
          start_datetime = excluded.start_datetime,
          end_datetime = excluded.end_datetime,
          min_age = excluded.min_age,
          max_age = excluded.max_age,
          price_min = excluded.price_min,
          price_max = excluded.price_max,
          is_free = excluded.is_free,
          indoor_outdoor = excluded.indoor_outdoor,
          category = excluded.category,
          registration_required = excluded.registration_required,
          registration_url = excluded.registration_url,
          image_url = excluded.image_url,
          source_name = excluded.source_name,
          source_url = excluded.source_url,
          last_verified_at = excluded.last_verified_at,
          status = case
            when excluded.status = 'cancelled' then 'cancelled'
            else public.events.status
          end
        where public.events.start_datetime >= now();

        get diagnostics v_row_count = row_count;
        v_inserted_count := v_inserted_count + v_row_count;
      end loop;
    end if;

    update public.events as event
    set status = 'cancelled'
    where event.recurring_series_id = v_series.id
      and event.recurrence_date >= v_today
      and event.start_datetime > now()
      and event.status = 'published'
      and (
        not v_series.is_active
        or v_series.review_status <> 'approved'
        or event.recurrence_date < v_series.start_date
        or (v_series.end_date is not null and event.recurrence_date > v_series.end_date)
        or (
          v_series.recurrence_frequency = 'weekly'
          and extract(isodow from event.recurrence_date) <> v_series.day_of_week
        )
        or (
          v_series.recurrence_frequency = 'monthly'
          and extract(day from event.recurrence_date) <> v_series.day_of_month
        )
        or exists (
          select 1
          from public.recurring_event_exceptions as exception
          where exception.series_id = v_series.id
            and exception.occurrence_date = event.recurrence_date
        )
      );
  end loop;

  return v_inserted_count;
end;
$$;
