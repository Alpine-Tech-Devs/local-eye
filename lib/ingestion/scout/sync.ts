import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "../../supabase/database.types";
import type {
  EventImport,
  NormalizedImport,
  SeriesImport,
  SourceConfig,
} from "./types";

type Client = SupabaseClient<Database>;

export interface ChangedRecord {
  id: string;
  title: string;
  changedFields: string[];
}

export interface SyncResult {
  seriesNew: Array<SeriesImport & { id: string }>;
  seriesUpdated: ChangedRecord[];
  eventsNew: Array<EventImport & { id: string }>;
  eventsUpdated: ChangedRecord[];
}

const IGNORED_COMPARISON_KEYS = new Set(["last_verified_at", "source_id", "external_id"]);

function normalizeForComparison(key: string, value: unknown): unknown {
  if (value === undefined) {
    return null;
  }
  if (
    typeof value === "string" &&
    (key.endsWith("_datetime") || key.endsWith("_at"))
  ) {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? value : parsed;
  }
  if (typeof value === "number") {
    return Number(value.toFixed(6));
  }
  if (typeof value === "string" && key.endsWith("_time")) {
    return value.slice(0, 8);
  }
  return value;
}

function changedFields<T extends Record<string, unknown>>(
  incoming: T,
  existing: Record<string, unknown>,
): string[] {
  const fields: string[] = [];
  for (const key of Object.keys(incoming)) {
    if (IGNORED_COMPARISON_KEYS.has(key)) {
      continue;
    }
    if (
      normalizeForComparison(key, incoming[key]) !==
      normalizeForComparison(key, existing[key])
    ) {
      fields.push(key);
    }
  }
  return fields;
}

function fail(message: string, error: unknown): never {
  throw new Error(message, { cause: error });
}

async function syncSeries(
  supabase: Client,
  source: SourceConfig,
  series: SeriesImport[],
  exceptions: NormalizedImport["exceptions"],
  result: SyncResult,
): Promise<Map<string, string>> {
  const idsByExternal = new Map<string, string>();
  if (series.length === 0) {
    return idsByExternal;
  }

  const { data: existingRows, error: readError } = await supabase
    .from("recurring_event_series")
    .select("*")
    .eq("source_id", source.id);
  if (readError) {
    fail(`Could not read existing series for ${source.id}.`, readError);
  }
  const existingByExternal = new Map(
    (existingRows ?? []).map((row) => [row.external_id ?? "", row]),
  );

  const toInsert: Array<SeriesImport & { review_status: string }> = [];
  const toUpdate: SeriesImport[] = [];
  for (const item of series) {
    const existing = existingByExternal.get(item.external_id);
    if (!existing) {
      toInsert.push({ ...item, review_status: "pending_review" });
      continue;
    }
    idsByExternal.set(item.external_id, existing.id);
    const fields = changedFields(
      item as unknown as Record<string, unknown>,
      existing as unknown as Record<string, unknown>,
    );
    if (fields.length > 0) {
      toUpdate.push(item);
      result.seriesUpdated.push({
        id: existing.id,
        title: item.title,
        changedFields: fields,
      });
    }
  }

  if (toInsert.length > 0) {
    const { data, error } = await supabase
      .from("recurring_event_series")
      .insert(toInsert)
      .select("id,external_id");
    if (error) {
      fail(`Could not insert new series for ${source.id}.`, error);
    }
    for (const row of data ?? []) {
      idsByExternal.set(row.external_id ?? "", row.id);
    }
    for (const item of toInsert) {
      const id = idsByExternal.get(item.external_id);
      if (id) {
        result.seriesNew.push({ ...item, id });
      }
    }
  }

  if (toUpdate.length > 0) {
    // Upserting without review_status leaves the human decision untouched.
    const { error } = await supabase
      .from("recurring_event_series")
      .upsert(toUpdate, { onConflict: "source_id,external_id" });
    if (error) {
      fail(`Could not update series for ${source.id}.`, error);
    }
  }

  const exceptionRows = exceptions.flatMap((exception) => {
    const seriesId = idsByExternal.get(exception.external_id);
    return seriesId
      ? [
          {
            series_id: seriesId,
            occurrence_date: exception.occurrence_date,
            reason: exception.reason,
          },
        ]
      : [];
  });
  if (exceptionRows.length > 0) {
    const { error } = await supabase
      .from("recurring_event_exceptions")
      .upsert(exceptionRows, { onConflict: "series_id,occurrence_date" });
    if (error) {
      fail(`Could not save series exceptions for ${source.id}.`, error);
    }
  }

  return idsByExternal;
}

async function syncEvents(
  supabase: Client,
  source: SourceConfig,
  events: EventImport[],
  result: SyncResult,
) {
  if (events.length === 0) {
    return;
  }

  const { data: existingRows, error: readError } = await supabase
    .from("events")
    .select("*")
    .eq("source_id", source.id)
    .is("recurring_series_id", null);
  if (readError) {
    fail(`Could not read existing events for ${source.id}.`, readError);
  }
  const existingByExternal = new Map(
    (existingRows ?? []).map((row) => [row.external_id ?? "", row]),
  );

  const toInsert: Array<EventImport & { status: string }> = [];
  const toUpdate: EventImport[] = [];
  for (const item of events) {
    const existing = existingByExternal.get(item.external_id);
    if (!existing) {
      toInsert.push({ ...item, status: "pending_review" });
      continue;
    }
    const fields = changedFields(
      item as unknown as Record<string, unknown>,
      existing as unknown as Record<string, unknown>,
    );
    if (fields.length > 0) {
      toUpdate.push(item);
      result.eventsUpdated.push({
        id: existing.id,
        title: item.title,
        changedFields: fields,
      });
    }
  }

  if (toInsert.length > 0) {
    const { data, error } = await supabase
      .from("events")
      .insert(toInsert)
      .select("id,external_id");
    if (error) {
      fail(`Could not insert new events for ${source.id}.`, error);
    }
    const ids = new Map((data ?? []).map((row) => [row.external_id, row.id]));
    for (const item of toInsert) {
      const id = ids.get(item.external_id);
      if (id) {
        result.eventsNew.push({ ...item, id });
      }
    }
  }

  if (toUpdate.length > 0) {
    const { error } = await supabase
      .from("events")
      .upsert(toUpdate, { onConflict: "source_id,external_id" });
    if (error) {
      fail(`Could not update events for ${source.id}.`, error);
    }
  }
}

/**
 * Writes a normalized import to Supabase. New rows land as
 * `pending_review`; rows that already exist get their content refreshed
 * while keeping whatever review decision a human already made.
 */
export async function syncImport(
  supabase: Client,
  source: SourceConfig,
  imported: NormalizedImport,
): Promise<SyncResult> {
  const result: SyncResult = {
    seriesNew: [],
    seriesUpdated: [],
    eventsNew: [],
    eventsUpdated: [],
  };
  await syncSeries(supabase, source, imported.series, imported.exceptions, result);
  await syncEvents(supabase, source, imported.events, result);
  return result;
}
