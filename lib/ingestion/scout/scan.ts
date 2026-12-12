import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "../../supabase/database.types";
import {
  contentHash,
  discoverIcsLinks,
  looksLikeIcs,
  parseJsonLdEvents,
} from "./discover";
import { PoliteFetcher, RobotsBlockedError } from "./fetch";
import { parseGenericIcs } from "./generic-ics";
import { detectRevizeCalendar, revizeJsonToIcs } from "./revize";
import { syncImport, type SyncResult } from "./sync";
import {
  emptyImport,
  resolveSourceConfig,
  toJson,
  type NormalizedImport,
  type SourceConfig,
  type SourceKind,
  type SourceRow,
  type SourceStatus,
} from "./types";

type Client = SupabaseClient<Database>;

export interface SourceReport {
  sourceId: string;
  sourceName: string;
  url: string;
  status: SourceStatus;
  detectedKind: SourceKind | null;
  feedUrl: string | null;
  sync: SyncResult;
  warnings: string[];
  error: string | null;
}

interface ScanDeps {
  supabase: Client;
  fetcher: PoliteFetcher;
  now?: Date;
}

interface Detected {
  kind: SourceKind;
  feedUrl: string | null;
  imported: NormalizedImport;
  hash: string | null;
}

async function detectAndParse(
  source: SourceConfig,
  fetcher: PoliteFetcher,
  now: Date,
  warnings: string[],
): Promise<Detected> {
  // A URL the operator marked as an ICS subscription is polled like a
  // calendar app would; everything else is treated as crawling.
  const page = await fetcher.fetchDocument(source.url, {
    respectRobots: source.kind !== "ics",
  });

  if (source.kind === "ics" || (source.kind === "auto" && looksLikeIcs(page.body, page.contentType))) {
    if (!looksLikeIcs(page.body, page.contentType)) {
      throw new Error("Source is marked as ICS but the response is not a calendar.");
    }
    return {
      kind: "ics",
      feedUrl: page.url,
      imported: parseGenericIcs(page.body, source, { now }),
      hash: null,
    };
  }

  if (source.kind === "auto") {
    const candidates = discoverIcsLinks(page.body, page.url).slice(0, 3);
    for (const candidate of candidates) {
      try {
        const feed = await fetcher.fetchDocument(candidate);
        if (looksLikeIcs(feed.body, feed.contentType)) {
          return {
            kind: "ics",
            feedUrl: feed.url,
            imported: parseGenericIcs(feed.body, source, { now }),
            hash: null,
          };
        }
      } catch (error) {
        warnings.push(
          `Linked calendar ${candidate} could not be used: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    const revize = detectRevizeCalendar(page.body, page.url);
    if (revize) {
      const data = await fetcher.fetchDocument(revize.dataUrl);
      let payload: unknown;
      try {
        payload = JSON.parse(data.body);
      } catch {
        throw new Error(`Revize calendar data at ${revize.dataUrl} was not JSON.`);
      }
      const converted = revizeJsonToIcs(payload);
      warnings.push(...converted.warnings);
      return {
        kind: "revize",
        feedUrl: revize.dataUrl,
        imported: parseGenericIcs(converted.ics, source, { now }),
        hash: null,
      };
    }
  }

  if (source.kind === "jsonld" || source.kind === "auto") {
    const imported = parseJsonLdEvents(page.body, source, { now });
    if (source.kind === "jsonld" || imported.events.length > 0) {
      return { kind: "jsonld", feedUrl: page.url, imported, hash: null };
    }
    warnings.push(...imported.warnings);
  }

  return {
    kind: "html",
    feedUrl: null,
    imported: emptyImport(),
    hash: contentHash(page.body),
  };
}

export async function scanSource(
  row: SourceRow,
  deps: ScanDeps,
): Promise<SourceReport> {
  const now = deps.now ?? new Date();
  const emptySync: SyncResult = {
    seriesNew: [],
    seriesUpdated: [],
    eventsNew: [],
    eventsUpdated: [],
  };
  const report: SourceReport = {
    sourceId: row.id,
    sourceName: row.name,
    url: row.url,
    status: "ok",
    detectedKind: null,
    feedUrl: null,
    sync: emptySync,
    warnings: [],
    error: null,
  };

  const { data: run, error: runError } = await deps.supabase
    .from("ingestion_runs")
    .insert({ source_id: row.id })
    .select("id")
    .single();
  if (runError) {
    throw new Error(`Could not start an ingestion run for ${row.id}.`, {
      cause: runError,
    });
  }

  let hash: string | null = row.last_content_hash;
  try {
    const source = resolveSourceConfig(row);
    const detected = await detectAndParse(source, deps.fetcher, now, report.warnings);
    report.detectedKind = detected.kind;
    report.feedUrl = detected.feedUrl;
    report.warnings.push(...detected.imported.warnings);

    if (detected.kind === "html") {
      hash = detected.hash;
      if (row.last_content_hash && row.last_content_hash !== detected.hash) {
        report.status = "changed";
      } else if (!row.last_content_hash) {
        report.warnings.push(
          "No calendar feed or JSON-LD found; recorded a baseline of the page text. Future changes will be flagged.",
        );
      }
    } else {
      report.sync = await syncImport(deps.supabase, source, detected.imported);
    }
  } catch (error) {
    if (error instanceof RobotsBlockedError) {
      report.status = "blocked_by_robots";
    } else {
      report.status = "error";
    }
    report.error = error instanceof Error ? error.message : String(error);
  }

  const finishedAt = new Date().toISOString();
  const { error: updateRunError } = await deps.supabase
    .from("ingestion_runs")
    .update({
      finished_at: finishedAt,
      status: report.status,
      detected_kind: report.detectedKind,
      series_new: report.sync.seriesNew.length,
      series_updated: report.sync.seriesUpdated.length,
      events_new: report.sync.eventsNew.length,
      events_updated: report.sync.eventsUpdated.length,
      warnings: toJson(report.warnings),
      error: report.error,
    })
    .eq("id", run.id);
  if (updateRunError) {
    console.error(`Could not finish ingestion run ${run.id}.`, updateRunError);
  }

  const { error: updateSourceError } = await deps.supabase
    .from("ingestion_sources")
    .update({
      last_fetched_at: finishedAt,
      last_content_hash: hash,
      last_status: report.status,
      last_error: report.error,
    })
    .eq("id", row.id);
  if (updateSourceError) {
    console.error(`Could not update source ${row.id}.`, updateSourceError);
  }

  return report;
}

export async function scanAllSources(
  supabase: Client,
  options: { onlySourceId?: string; fetcher?: PoliteFetcher; now?: Date } = {},
): Promise<SourceReport[]> {
  let query = supabase
    .from("ingestion_sources")
    .select("*")
    .eq("enabled", true)
    .order("id");
  if (options.onlySourceId) {
    query = query.eq("id", options.onlySourceId);
  }
  const { data: rows, error } = await query;
  if (error) {
    throw new Error("Could not load ingestion sources.", { cause: error });
  }

  const fetcher = options.fetcher ?? new PoliteFetcher();
  const reports: SourceReport[] = [];
  for (const row of rows ?? []) {
    console.log(`Scanning ${row.id} (${row.url})…`);
    const report = await scanSource(row, { supabase, fetcher, now: options.now });
    console.log(
      `  ${report.status}: ${report.sync.seriesNew.length} new series, ${report.sync.eventsNew.length} new events` +
        (report.error ? ` — ${report.error}` : ""),
    );
    reports.push(report);
  }
  return reports;
}
