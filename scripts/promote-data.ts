import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";

const [source, ...extra] = process.argv.slice(2);
if (!source || extra.length || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(source)) {
  throw new Error("Usage: pnpm promote:data <source-id>");
}

const common = `title, description, venue_name, address, city, state, latitude,
  longitude, min_age, max_age, price_min, price_max, is_free, indoor_outdoor,
  category, registration_required, registration_url, image_url, source_name,
  source_url, source_id, external_id`;
const columns = {
  ingestion_sources: "id, name, url, kind, defaults, title_filters, enabled, notes",
  recurring_event_series: `${common}, recurrence_frequency, day_of_week,
    day_of_month, start_date, end_date, start_time, duration_minutes,
    time_zone, is_active, review_status`,
  events: `${common}, start_datetime, end_datetime, last_verified_at, status`,
};

// Read a single snapshot. Keep the JSON as text to avoid rounding numeric fields.
const snapshot = execFileSync("docker", [
  "exec", "supabase_db_local-eye", "psql", "-XAtq", "-U", "postgres", "-d", "postgres",
  "-v", "ON_ERROR_STOP=1", "-c", `
  begin read only;
  with src as (select ${columns.ingestion_sources} from public.ingestion_sources where id = '${source}'),
  series as (select ${columns.recurring_event_series} from public.recurring_event_series where source_id = '${source}'),
  singles as (select ${columns.events} from public.events where source_id = '${source}' and recurring_series_id is null),
  exceptions as (
    select s.external_id, e.occurrence_date, e.reason
    from public.recurring_event_exceptions e
    join public.recurring_event_series s on s.id = e.series_id
    where s.source_id = '${source}'
  )
  select json_build_object(
    'ingestion_sources', array(select src from src),
    'recurring_event_series', array(select series from series),
    'events', array(select singles from singles),
    'exceptions', array(select exceptions from exceptions)
  );
  rollback;`,
], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();

const data = JSON.parse(snapshot);
if (!data.ingestion_sources.length) throw new Error(`No local source: ${source}`);
for (const row of [...data.recurring_event_series, ...data.events]) {
  if (row.external_id == null) throw new Error("Cannot match a row without external_id");
}

function insert(table: keyof typeof columns) {
  const isSource = table === "ingestion_sources";
  const key = isSource ? "id" : "external_id";
  const decision = isSource ? "enabled::text" : table === "events" ? "status" : "review_status";
  return `
with incoming as (
  select ${columns[table]} from json_populate_recordset(null::public.${table},
    (select payload->'${table}' from pg_temp.library_snapshot))
), added as (
  insert into public.${table} (${columns[table]})
  select * from incoming
  on conflict (${isSource ? "id" : "source_id, external_id"}) do nothing
  returning ${key}
)
insert into pg_temp.library_report
select '${table}', i.${key}, ${isSource ? "i.name" : "i.title"}, i.${decision},
       case when a.${key} is null then 'keep production' else 'insert' end
from incoming i left join added a using (${key});
`;
}

const sql = `-- ${source}: run the entire script. Preview rolls back; change ONLY the final ROLLBACK to COMMIT to apply.
begin;
set local standard_conforming_strings = on;
create temporary table library_snapshot (payload json) on commit drop;
create temporary table library_report (
  kind text, identity_key text, label text, local_value text, action text
) on commit drop;
insert into pg_temp.library_snapshot values ('${snapshot.replaceAll("'", "''")}');
${insert("ingestion_sources")}
${insert("recurring_event_series")}
${insert("events")}
-- Resolve the destination series UUID even if the parent already existed.
with incoming as (
  select s.id as series_id, s.external_id, s.title, e.occurrence_date, e.reason
  from json_to_recordset((select payload->'exceptions' from pg_temp.library_snapshot))
    as e(external_id text, occurrence_date date, reason text)
  left join public.recurring_event_series s
    on s.source_id = '${source}' and s.external_id = e.external_id
), added as (
  insert into public.recurring_event_exceptions (series_id, occurrence_date, reason)
  select series_id, occurrence_date, reason from incoming
  on conflict (series_id, occurrence_date) do nothing
  returning series_id, occurrence_date
)
insert into pg_temp.library_report
select 'exceptions', i.external_id, i.title, i.occurrence_date::text,
       case when a.series_id is null then 'keep production' else 'insert' end
from incoming i left join added a using (series_id, occurrence_date);

select * from pg_temp.library_report order by kind, action, identity_key;
ROLLBACK;
`;

mkdirSync("backups", { recursive: true });
const path = `backups/promote-${source}-${Date.now()}.sql`;
writeFileSync(path, sql, { flag: "wx", mode: 0o600 });
console.log(`${data.recurring_event_series.length} series, ${data.events.length} one-time events, ${data.exceptions.length} exceptions`);
console.log(`Preview SQL: ${path}\nNo production connection made.`);
