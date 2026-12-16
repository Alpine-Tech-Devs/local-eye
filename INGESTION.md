# Local Eye — Event Ingestion Review & Automation Roadmap

Companion to [PLAN.md](./PLAN.md) and [PRODUCT.md](./PRODUCT.md). This document reviews how event data currently gets into Supabase, identifies the manual bottlenecks, and proposes an architecture that makes adding new sources, towns, and one-time events scalable.

> **Status:** Section 0 describes the *implemented* scout pipeline. Sections 1–4 are the original review and longer-term roadmap.

---

## 0. The scout (implemented)

`pnpm scout` is the "agent" that watches a list of URLs you maintain in Supabase, pulls in anything new as **pending review**, and reports back. Nothing it finds goes live until you approve it.

### 0.1 One-time setup (production go-live checklist)

Nothing below runs until all five are done. Order matters.

1. **Apply the migration** `supabase/migrations/20261204020000_create_ingestion_sources.sql` to production: `supabase db push --linked`. It creates `ingestion_sources`, `ingestion_runs`, and adds `review_status` to `recurring_event_series` (existing series default to `approved`, so nothing changes for them). Locally, use `supabase migration up --local` to keep existing data, and back up first per [Docker.md §4a](./Docker.md#4a-back-up-and-restore-local-data) if you intend to `db reset`.
2. **Insert the source rows in production.** Seeds (`supabase/seed.sql`) only run locally; paste the whole `insert` from that file (South Berwick + Dover) into the production SQL editor. Approve the first batch before deploying the UI change that enables Dover in the town picker, so the town never appears empty.
3. **Add Actions secrets.** GitHub repo → Settings → Secrets and variables → Actions: `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` with the **production** values.
4. **Merge to `main`.** GitHub only runs scheduled workflows from the default branch.
5. **Trigger once by hand** (*Actions → Scout event sources → Run workflow*) and confirm a `scout-review` issue appears with the first batch to approve.

### 0.1a How data gets picked up over time (the nightly loop)

Once set up, this is the cycle every night. The only human step is #3.

| When (Eastern) | What | Where |
|---|---|---|
| **1:15 AM** | **Scout runs.** Re-fetches every enabled source and diffs it against Supabase by `(source_id, external_id)`. | GitHub Actions, `.github/workflows/scout.yml` (06:15 UTC) |
| right after | **Report.** If anything needs attention, a GitHub issue labelled `scout-review` is opened (or commented on if one is already open). Quiet nights produce nothing. | GitHub Issues → your notifications |
| **whenever you get to it** | **You approve / reject** in Supabase Studio (see §0.3). | Supabase Studio |
| **3:00 AM** | **Generator runs.** `generate_recurring_event_occurrences(365)` turns every approved, active series into dated `events` rows. | Vercel Cron → `/api/recurrences/generate` (08:00 UTC) |

What the scout does with each thing it sees:

| Situation | Result | On the site? |
|---|---|---|
| **New series** — e.g. the library posts "Pre-K Storytime, Wednesdays, Jan 7 – Mar 25" as a new calendar entry | Inserted with `review_status = 'pending_review'`; listed in the issue with approval SQL | Not until you approve, then after the next generator run |
| **New one-time event** | Inserted with `status = 'pending_review'` | Not until you set `published` |
| **Existing series changed** — end date extended, time moved, snow-day `EXDATE` added | Row updated in place; your `approved`/`rejected` decision is **kept**; changed fields listed in the issue | Immediately (after next generator run) if already approved |
| **Nothing changed** | No writes; source listed as "quiet" | — |
| **Series reached its `end_date`** | Nothing — the generator simply stops producing occurrences past that date | Cards disappear naturally |
| **Fetch failed / blocked by robots.txt** | Nothing is cancelled or deleted; source flagged in the "Problems" section | Unchanged |

**Example — the storytimes over the holidays.** The fall sessions end Dec 17–18. From Dec 19 there are no storytime cards, which is correct: the library hasn't scheduled any. When the library posts the winter session (late December or early January), that night's scout picks it up → issue in your inbox the next morning → you approve → occurrences appear by the following morning (or immediately if you run `select public.generate_recurring_event_occurrences(365);` in the SQL editor after approving). If you're slow to approve, the site just has no storytime for those days — never stale or wrong data.

**Timing guarantees.** Worst case from "library posts it" to "on the site" is about two nights plus your approval. To shortcut: *Actions → Scout event sources → Run workflow* re-scans on demand, and the SQL above regenerates on demand.

**Things that stay manual by design.**

- *Approval.* Everything waits for review (your choice). If a source proves reliable, a per-source `auto_approve` flag is a small follow-up that would turn the issue into a notification only.
- *Rice Public Library (Kittery).* Blocked by their robots.txt (§0.2a / §0.4); `pnpm ingest:rice-library` remains manual until the library provides an iCal subscription URL.
- *Age ranges the source doesn't state.* LEGO Club, Kids Club!, CRAFTernoon, Creator Studio have no ages in the library's descriptions, so `min_age`/`max_age` are null and they match any child. Set them on the **series** row in Studio once; the next generator run copies them to all future occurrences and re-scans won't overwrite your edit unless the library changes its description.

**Where to look when something seems off.**

| Question | Check |
|---|---|
| Did the scout run last night? | Actions tab → latest "Scout event sources" run; or `select * from ingestion_runs order by started_at desc limit 5` |
| Why isn't a source producing anything? | `ingestion_sources.last_status` / `last_error`; the issue's "Problems" section |
| Why isn't an approved series on the site? | Is `is_active = true`? Has `end_date` passed? Has the generator run since you approved (`events.recurring_series_id = <id>`)? |
| Why did an event vanish? | `events.status` — `cancelled` means the source added an exception or the series was deactivated/rejected; it is never deleted |

### 0.2 Adding a place to watch

Insert one row per URL into `public.ingestion_sources` (Supabase Studio → Table editor, or SQL):

```sql
insert into public.ingestion_sources (id, name, url, defaults, title_filters, notes)
values (
  'dover-public-library',
  'Dover Public Library',
  'https://library.dover.nh.gov/events',
  '{
    "town": "dover",
    "venue_name": "Dover Public Library",
    "address": "73 Locust St",
    "category": "Educational",
    "is_free": true,
    "indoor_outdoor": "indoor"
  }',
  null,                      -- or e.g. '{storytime,"story time",toddler,baby}' to import only matching titles
  'Children''s room calendar'
);
```

| Column | Meaning |
|---|---|
| `id` | kebab-case slug; becomes `source_id` on every imported row |
| `url` | the events page **or** a calendar feed URL (HTTPS only) |
| `kind` | `auto` (default) lets the scout figure it out; set `ics` when the URL is a calendar subscription feed you copied from the site's *Subscribe / Export* button |
| `defaults.town` | **required** — slug from `lib/geo/towns.ts`; supplies city, state, and coordinates |
| `defaults.*` | venue name, address, default category, free/paid, indoor/outdoor, age range, `registration_required`, `time_zone`; each event may override from its own data (e.g. ages parsed from the description, category inferred from the title) |
| `title_filters` | optional case-insensitive substrings; only matching events are imported |
| `enabled` | set `false` to pause a source without deleting it |

What the scout does with each URL, in order:

1. **It's an ICS feed** → recurring rules (`RRULE: weekly on Friday`) become `recurring_event_series` rows; non-recurring entries within 180 days become `events` rows; `EXDATE`s become `recurring_event_exceptions`. Rules the series model can't store (biweekly, "second Tuesday") are expanded into dated `events` so nothing is dropped. Series that already ended are ignored.
2. **It's an HTML page that links to an ICS feed** (`<link rel="alternate" type="text/calendar">`, `.ics`/`webcal:` links) → follows the first working link and treats it as above.
3. **It's a Revize CMS calendar** (many Maine/NH town and library sites, e.g. `southberwickmaine.org`) → reads the JSON endpoint behind the calendar widget, which carries real `RRULE`/`EXDATE` data, and treats it as an ICS feed.
4. **It's an HTML page with schema.org `Event` JSON-LD** → one-time events are extracted (name, start/end, venue, price, registration link, image).
5. **Otherwise** → a hash of the page text is stored; the next time the text changes the source is flagged **"page changed — go look"**.

### 0.2a Library-by-library status

Checked on 2026-12-11 by probing each site the way the scout does (robots.txt, platform, feed links).

| Library | Platform | robots.txt | Automatable? | How |
|---|---|---|---|---|
| **South Berwick, ME** | Revize CMS | allows | ✅ **Live** | In `seed.sql`. Revize adapter reads the JSON feed behind `southberwickmaine.org/library/calendar.php`. First run: 8 active series incl. Pre-K and Littles' Storytime, 25 one-time events; storytime rows matched the old importer exactly. |
| **Dover, NH** | Assabet Interactive | allows (only `/admin/`) | ✅ **Live** | In `seed.sql`; Dover is enabled in the town picker (`lib/geo/towns.ts`). First local run: 16 kids' events pending. Public ICS at `dovernh.assabetinteractive.com/calendar/upcoming-events.ics` (55 events, ~30-day window, per-event detail URLs, ages in descriptions). Storytimes are published as dated events rather than `RRULE`s, so each week's sessions arrive as new one-time items — with the kids `title_filters` that's roughly 5–10 items a week to approve. Good first candidate for a per-source `auto_approve` flag. |
| **Portsmouth, NH** | LibraryCalendar (Library Market) at `portsmouthpl.librarycalendar.com` | **`Disallow: /`** for all but search engines | 🚫 Blocked | Same situation as Kittery — see below. The city page `portsmouthnh.gov/library` only links out to it. |
| **York, ME** | LibraryCalendar at `yorkpl.librarycalendar.com` (main WordPress site has no event data of its own) | **`Disallow: /`** | 🚫 Blocked | Same as Kittery. |
| **Kittery, ME (Rice)** | LibraryCalendar at `ricepl.librarycalendar.com` | **`Disallow: /`** | 🚫 Blocked | Manual `pnpm ingest:rice-library` for now; see "Keeping Kittery current". |
| **Ogunquit, ME** | WordPress, programs as static pages/PDFs; Story Hour is summer-only ("check back in the spring") | allows | ⚠️ Change-detect only | Add `https://ogunquitlibrary.com/story-hour/` as a source; the scout will flag it when the page text changes (e.g. the 2027 schedule is posted) and you enter the series by hand. Too small to justify more. |

**Keeping Kittery (and Portsmouth, York) current.** All three run Library Market's LibraryCalendar, whose robots.txt disallows every non-search-engine bot, so the scout refuses them and the per-date scraping in `pnpm ingest:rice-library` is also outside what their robots.txt permits. Options, best first:

1. **Ask for a calendar subscription URL.** Library Market calendars can expose an iCal subscription feed (the same thing patrons use to add the library calendar to Google/Apple Calendar). One email to the children's librarian covers it; a subscription URL is meant to be polled, so it is added as `kind = 'ics'` and the scout handles it nightly like any other feed. Suggested wording:

   > Hi — I run Little Plans Around Here, a free listing of kids' and family events on the Seacoast. I'd love to include [Library]'s children's programs automatically so parents always see your current storytimes. Does your LibraryCalendar offer an iCal/ICS subscription link for the children's calendar (or the full calendar)? We'd poll it once a night and always link back to your event pages. If that's not available, would you be open to allowing our crawler (User-Agent `LocalEye-scout`) in your robots.txt for the `/events` pages? Thanks!

   Same email works for Portsmouth and York; three libraries, one template.
2. **Until then, the manual path.** `pnpm ingest:rice-library` reads the two committed `.ics` exports in `data/ingestion/rice-public-library/`, which only cover the current session (UNTIL dates ~6 months out). To refresh: download the Tuesday and Friday Story Time exports again from the library's event pages, replace the files, update `RICE_PUBLIC_LIBRARY_CANCELLATIONS` in `lib/ingestion/rice-public-library-links.ts` for any holiday skips, run the script. Expect to do this each time the library starts a new session (roughly January, June, September). Note the script's per-date fragment fetching should be considered legacy given the robots.txt finding.
3. **Do not** work around the block (fake user agents, proxies). The scout is built to refuse, and the project depends on libraries trusting it.

Once a South Berwick source row is approved in production, retire the old path: the `sync_south_berwick_littles_storytime` series (`source_id = 'south-berwick-public-library'`) are already `is_active = false`; `pnpm ingest:south-berwick` can be removed in a follow-up.

### 0.3 Reviewing what it found

After each run the workflow opens (or comments on) a GitHub issue labelled `scout-review` with:

- a table of **new recurring series** and **new one-time events** per source, with their Supabase ids,
- rows whose source data changed since last time,
- sources blocked by robots.txt or that errored,
- a ready-to-paste SQL block to approve everything in one go.

Approve in Supabase Studio by editing the row if needed and then setting:

| Table | Column | Pending | Approve | Reject |
|---|---|---|---|---|
| `recurring_event_series` | `review_status` | `pending_review` | `approved` | `rejected` |
| `events` | `status` | `pending_review` | `published` | `rejected` |

Approved series start producing dated events on the next daily `/api/recurrences/generate` run (08:00 UTC). Only `published` events are visible to the site. Re-scans refresh the content of rows you've already approved **without** resetting your decision, and report the changed fields in the issue.

Run locally against your dev project with `pnpm scout` (prints the report) or `pnpm scout --source dover-public-library --out report.md`.

### 0.4 Scraping policy (what the scout will and won't do)

- Identifies itself with a `LocalEye-scout` User-Agent that links back to this repo.
- Fetches `robots.txt` once per host and **refuses** disallowed paths; honours `Crawl-delay` (capped at 10 s) and otherwise waits ≥1 s between requests to the same host. An unreadable robots.txt (5xx / network error) is treated as "do not crawl".
- Only follows public HTTPS URLs; never logs in, never bypasses bot challenges, caps responses at 4 MiB.
- Blocked sources are reported as `blocked_by_robots` so you can email the venue for a feed URL rather than work around it.
- **Exception:** a source you explicitly mark `kind = 'ics'` is polled like a calendar app polls a subscription (RFC 9309 governs crawlers; a subscription URL exists to be fetched periodically). robots.txt is *not* consulted for that one URL. Use this only for URLs taken from a site's own Subscribe/Export control.
- Facebook, Instagram, Eventbrite-style platforms are out of scope regardless of robots.txt.

> **Known issue — Rice Public Library.** `ricepl.librarycalendar.com/robots.txt` ends with `User-agent: * / Disallow: /` and allow-lists only search engines and social preview bots. The scout therefore refuses to crawl it, and the per-date HTML fragment fetches in `lib/ingestion/rice-public-library-links.ts` (used by `pnpm ingest:rice-library`) are also outside what that robots.txt permits. The committed Rice `.ics` files are per-event "iCal Export" downloads, not a subscription feed. Recommended: ask the library for an ICS subscription URL (Library Market sites can provide one) and add it as `kind = 'ics'`; until then, keep Rice on the manual export path.

### 0.5 Files

| Path | Role |
|---|---|
| `lib/ingestion/scout/types.ts` | source config + defaults schema, import shapes |
| `lib/ingestion/scout/robots.ts`, `fetch.ts` | robots.txt evaluation, polite fetcher |
| `lib/ingestion/scout/discover.ts` | ICS detection, feed link discovery, JSON-LD events, page hashing |
| `lib/ingestion/scout/generic-ics.ts` | any ICS → series / events / exceptions |
| `lib/ingestion/scout/revize.ts` | Revize CMS calendar detection + JSON → synthetic ICS |
| `lib/ingestion/scout/sync.ts` | writes to Supabase; new → pending, existing → refresh |
| `lib/ingestion/scout/scan.ts` | per-source orchestration + `ingestion_runs` bookkeeping |
| `lib/ingestion/scout/report.ts` | Markdown report for the GitHub issue |
| `scripts/scout.ts`, `.github/workflows/scout.yml` | CLI + nightly schedule |

---

## 1. Current state (before the scout)

The pipeline is already automated **downstream** (turning series into dated events). The manual work is all **upstream** (getting series and one-time events into the database in the first place).

| Layer | Status | Where |
|---|---|---|
| Occurrence generation (series → dated `events` rows) | ✅ Automated daily | `generate_recurring_event_occurrences` SQL function, run by Vercel Cron via `app/api/recurrences/generate/route.ts` |
| Series ingestion (library storytimes) | ⚠️ Semi-manual | Two bespoke scripts run locally by hand: `scripts/ingest-south-berwick-library.ts`, `scripts/ingest-rice-public-library.ts` |
| Source data (ICS feeds) | ❌ Manual | `.ics` files downloaded by hand and committed to `data/ingestion/`; stale immediately |
| One-time events | ❌ Fully manual | Typed into Supabase Studio row by row |
| Discovering new events/sources | ❌ Fully manual | No process |

### Scalability problems in the code

1. **Every source is bespoke end-to-end.**
   South Berwick syncs through a source-specific RPC (`sync_south_berwick_littles_storytime`). Rice does direct table upserts plus a source-specific table (`rice_public_library_occurrence_source_links`). Adding source #3 means a new parser, a new script, and likely new migrations — cost grows linearly with the number of sources.

2. **Facts are hardcoded in TypeScript.**
   The Thanksgiving cancellation lives in `lib/ingestion/rice-public-library-links.ts` (`RICE_PUBLIC_LIBRARY_CANCELLATIONS`). Venue addresses, target titles, categories, and age defaults are constants in each parser. Changing *data* requires a *code deploy*.

3. **Parsers fail-fast on anything unexpected.**
   e.g. `getAgeRange` throws if a description has no age range. Fine for two curated feeds; with 20 sources one odd event will abort an entire run.

4. **No observability.**
   Nothing records when a source last synced, whether it succeeded, or how many rows changed. A silently broken feed looks identical to a quiet one.

5. **Scripts duplicate boilerplate.**
   Env loading, Supabase client construction, file size checks, and error handling are copy-pasted between the two scripts.

---

## 2. Target architecture

[PLAN.md](./PLAN.md) Phase 3 already names the right shape (a `SourceAdapter` contract + source registry). This section makes it concrete.

### 2.1 Config-driven sources (biggest win)

Replace code-per-source with a table. For a standard ICS feed, **adding a new library becomes an `INSERT`, not a pull request.**

```sql
create table public.ingestion_sources (
  id text primary key,                     -- 'rice-public-library'
  name text not null,                      -- 'Rice Public Library'
  adapter text not null,                   -- 'generic-ics' | 'rice-library-html' | 'rss' | ...
  feed_url text,                           -- live feed, fetched on schedule
  defaults jsonb not null default '{}',    -- venue_name, address, city, state, lat, lng,
                                           -- category, indoor_outdoor, is_free, age range…
  title_filters text[],                    -- optional: only import matching titles
  enabled boolean not null default true,
  last_synced_at timestamptz,
  last_status text,                        -- 'ok' | 'error' | 'stale'
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.ingestion_runs (
  id uuid primary key default gen_random_uuid(),
  source_id text not null references public.ingestion_sources (id),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'running',  -- 'running' | 'ok' | 'error'
  series_upserted integer not null default 0,
  events_upserted integer not null default 0,
  events_cancelled integer not null default 0,
  occurrences_generated integer not null default 0,
  warnings jsonb not null default '[]',    -- per-event soft failures
  error text
);
```

Both tables are service-role only (same RLS pattern as `recurring_event_series`).

### 2.2 `SourceAdapter` interface + one shared pipeline

```ts
// lib/ingestion/adapter.ts
export interface SourceConfig {
  id: string;
  name: string;
  adapter: string;
  feedUrl: string | null;
  defaults: Partial<SeriesDefaults>;
  titleFilters: string[] | null;
}

export interface NormalizedImport {
  series: SeriesImport[];          // recurring_event_series rows (+ source_id/external_id)
  exceptions: ExceptionImport[];   // cancellations keyed by external_id + date
  oneTimeEvents: EventImport[];    // events rows with source_id/external_id
  occurrenceLinks?: OccurrenceLinkImport[]; // per-date detail URLs (Rice)
  warnings: string[];              // soft failures, do not abort the run
}

export interface SourceAdapter {
  readonly id: string;
  fetch(source: SourceConfig): Promise<string>;            // raw feed text/HTML
  parse(raw: string, source: SourceConfig): NormalizedImport;
}
```

A single `lib/ingestion/pipeline.ts` then does what both scripts currently duplicate:

```
load source configs (enabled = true)
  → adapter.fetch()
  → adapter.parse()
  → validate with Zod (reuse lib/events/schema.ts)
  → upsert series on (source_id, external_id)
  → upsert one-time events on (source_id, external_id)
  → upsert exceptions and occurrence links
  → reconcile: cancel future rows no longer present in an authoritative feed
  → generate_recurring_event_occurrences()
  → write ingestion_runs row
```

**Adapters to start with:**

| Adapter | Covers | Notes |
|---|---|---|
| `generic-ics` | Any iCal feed (most library calendars, Google Calendar, town calendars) | ~90% of the two existing parsers generalizes: title filters, defaults, EXDATE → exceptions, weekly RRULE → series, non-recurring VEVENT → one-time event |
| `rice-library-html` | Rice's per-date detail links | Thin wrapper: delegates to `generic-ics`, then scrapes the calendar fragment for `occurrence_source_links` |
| `rss` | Sites that publish events as RSS | Later |
| `json-api` | Sites with a public events JSON endpoint (e.g. Eventbrite organizer, some rec departments) | Later |

### 2.3 Generalize the source-specific DB objects

- `rice_public_library_occurrence_source_links` → generic `occurrence_source_links (series_id, occurrence_date, source_url)`.
- `sync_south_berwick_littles_storytime` → one `sync_recurring_series(p_source_id, p_series, p_exceptions)` RPC used by every source. It upserts, deactivates series missing from an authoritative import, and returns counts.
- Cancellations (e.g. Thanksgiving) become rows in `recurring_event_exceptions`, entered once or picked up automatically from `EXDATE`/`STATUS:CANCELLED` in the live feed — not TypeScript constants.

### 2.4 Live feeds instead of committed snapshots

Both librarycalendar.com sites (Rice uses it) expose live ICS export URLs. Store the URL in `ingestion_sources.feed_url` and fetch on schedule. Keep the `.ics` files in `lib/ingestion/fixtures/` **only** as test fixtures. Confirm whether South Berwick's calendar offers a stable public ICS URL; if not, keep the manual-upload path as a fallback adapter (`manual-ics-upload`) that reads from a file path.

### 2.5 Scheduling

Two reasonable options:

| Option | Pros | Cons |
|---|---|---|
| **Vercel Cron → `/api/ingest`** | Reuses the existing `CRON_SECRET` pattern and deployment | Function timeouts; Rice's 1 req/sec politeness delay can exceed limits. Mitigate with one source per invocation (`/api/ingest?source=…`) or `maxDuration` |
| **GitHub Actions scheduled workflow** running `pnpm ingest` | No timeout pressure, secrets in repo settings, logs and retry for free, easy manual re-run | A second deploy surface to manage |

Recommendation: GitHub Actions for the full nightly sync (especially scraping-heavy sources); keep the Vercel route for lightweight on-demand re-sync of a single source.

### 2.6 Resilience and observability

- Collect per-event failures as `warnings` instead of throwing; skip the bad event, import the rest.
- Each run writes an `ingestion_runs` row. A source with no successful run in N days is flagged `stale`.
- Only mark events `cancelled`/unpublished after a **successful, authoritative** sync (never on a fetch error).
- Retry with backoff on fetch errors; alert (email/Slack webhook) on consecutive failures.

---

## 3. Adding new events in town — what can be automated?

Short answer: **most of it can be automated, but not all of it should go live without a human glance.** Think of it as three tiers.

### Tier 1 — Structured feeds: fully automated ✅

Anything that publishes iCal, RSS, or a JSON API. In the Seacoast this covers a surprising amount:

- **Public libraries** — nearly all use LibraryCalendar, Communico, LibCal, or Google Calendar, all of which export ICS.
- **Recreation departments** — many use MyRec, RecDesk, or CivicRec, which have ICS/RSS or at least predictable HTML.
- **Town/community calendars** — CivicPlus, Granicus, and Google Calendar-backed town sites export ICS.
- **Museums / nature centers** — Children's Museum of NH, Seacoast Science Center, etc. often expose ICS or an events API via their CMS (WordPress "The Events Calendar" has a public REST API and ICS export).
- **Eventbrite / Meetup** — organizer pages have public APIs.
- **Facebook / Instagram** — **not** automatable reliably; API access is restricted and scraping violates ToS. Treat these as manual-tip sources only.

Once the `generic-ics` adapter exists, onboarding one of these is: find the feed URL → `INSERT` into `ingestion_sources` with venue defaults → done. Both recurring series **and** one-time events in the feed flow through automatically.

### Tier 2 — Unstructured web pages: automated extraction, human review ⚠️

Farms, indoor play spaces, chambers of commerce, and small businesses usually have an "Events" HTML page with no feed. Options, in increasing ambition:

1. **Deterministic HTML extraction** for sites with stable markup (what the Rice link scraper already does). Cheap, brittle to redesigns.
2. **Schema.org `Event` JSON-LD extraction.** Many CMS/plugins embed structured `<script type="application/ld+json">` event data for SEO. A generic `jsonld-event` adapter can read this with zero site-specific code. Try this *before* writing custom scrapers — it's the highest-leverage unstructured option.
3. **LLM extraction** (PRODUCT.md already anticipates this). Fetch the page, hand the text to a model with the `EventSchema` as the output contract, write results to a staging table with `status = 'pending_review'`. A reviewer approves/edits/rejects in a tiny admin UI; approved rows get `status = 'published'`.

Tier 2 should **always** land in review first. Dates, ages, and prices extracted from prose are the fields most likely to be subtly wrong, and wrong data erodes the trust the product depends on.

### Tier 3 — Discovery of *new* sources and one-off events: mostly manual, can be assisted 🧑

Finding out that a new farm is doing a pumpkin festival or a new play café opened in Dover is a *discovery* problem, not an ingestion problem. Automation can assist but not replace it:

- **Seed list per town.** For each of the 14 towns in `lib/geo/towns.ts`, maintain a checklist of institution types (library, rec dept, town calendar, museum, farms, chamber). Working through it once per town yields most Tier 1 feeds.
- **Periodic "feed hunt" job.** For each known venue domain, probe common paths (`/events/feed`, `/?ical=1`, `/events.ics`, `/feed`) and look for `<link rel="alternate" type="text/calendar">` or JSON-LD. Surfaces new feeds with no manual browsing.
- **Change monitoring.** For venues with only an HTML page, hash the events page nightly and flag it for review when it changes — you only look when something's new.
- **Community submissions.** A public "Suggest an event" form (reuse `EventSchema` + towns geocoding) writing to the same `pending_review` staging table. Zero-cost discovery from parents and organizers; the review step keeps quality.
- **Admin quick-add form.** For things you learn about in person or on Facebook, a validated form beats Supabase Studio: picks town → autofills lat/lng/state, enforces category enum, validates URLs, defaults `source_name`. Still manual entry, but 30 seconds instead of 5 minutes and no typos.

### Summary

| Kind of event | Automatable? | Mechanism |
|---|---|---|
| Recurring programs at institutions with feeds | Yes, fully | `generic-ics` adapter + schedule |
| One-time events at institutions with feeds | Yes, fully | Same adapter — non-recurring VEVENTs → `events` rows |
| Events on HTML-only pages | Yes, with review | JSON-LD → deterministic scraper → LLM extraction, all landing in `pending_review` |
| Events only announced on Facebook/Instagram | No | Manual quick-add or community submission |
| Discovering a brand-new venue/source | Partially | Per-town seed checklist + feed-hunt job + submissions |

---

## 4. Suggested order of work

1. **Migrations:** `ingestion_sources`, `ingestion_runs`, generic `occurrence_source_links`, generic `sync_recurring_series` RPC. Seed the two existing sources, move the Thanksgiving cancellation into `recurring_event_exceptions`.
2. **Refactor:** extract `SourceAdapter` + `pipeline.ts`; port South Berwick and Rice onto a `generic-ics` adapter (existing tests protect parsing behavior). Collapse the two scripts into `pnpm ingest [--source id]`.
3. **Live feeds:** switch Rice to its live ICS URL; confirm or fall back for South Berwick.
4. **Schedule:** GitHub Actions nightly workflow (and/or `/api/ingest` route). Add stale-source flagging.
5. **One-time events:** let the `generic-ics` adapter import non-recurring VEVENTs; onboard 3–5 more Tier 1 sources (one per town to start) purely via `INSERT`.
6. **Review queue:** staging status + minimal admin page; add a `jsonld-event` adapter and the community submission form on top of it.
7. **Later:** LLM extraction for HTML-only venues, feed-hunt job, page-change monitoring.

Steps 1–2 deliver the key property — *a new source is configuration, not code* — without changing anything users see.
