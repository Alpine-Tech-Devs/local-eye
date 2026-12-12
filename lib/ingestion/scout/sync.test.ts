import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import type { Database } from "../../supabase/database.types";
import { syncImport } from "./sync";
import { makeSourceConfig } from "./test-helpers";
import type { NormalizedImport } from "./types";

interface Call {
  table: string;
  op: "insert" | "upsert";
  rows: Record<string, unknown>[];
  onConflict?: string;
}

/** Minimal stand-in for the PostgREST builder covering what syncImport uses. */
function fakeSupabase(existing: Record<string, Record<string, unknown>[]>) {
  const calls: Call[] = [];
  let nextId = 1;
  const client = {
    from(table: string) {
      const rows = existing[table] ?? [];
      return {
        select() {
          const builder = {
            eq: () => builder,
            is: () => builder,
            then: (resolve: (value: unknown) => void) =>
              resolve({ data: rows, error: null }),
          };
          return builder;
        },
        insert(payload: Record<string, unknown>[]) {
          calls.push({ table, op: "insert", rows: payload });
          return {
            select: async () => ({
              data: payload.map((row) => ({
                id: `${table}-${nextId++}`,
                external_id: row.external_id,
              })),
              error: null,
            }),
          };
        },
        upsert: async (payload: Record<string, unknown>[], options: { onConflict: string }) => {
          calls.push({ table, op: "upsert", rows: payload, onConflict: options.onConflict });
          return { error: null };
        },
      };
    },
  };
  return { client: client as unknown as SupabaseClient<Database>, calls };
}

const source = makeSourceConfig();

const series = {
  source_id: source.id,
  external_id: "storytime@fixture",
  title: "Friday Storytime",
  description: null,
  venue_name: "Test Public Library",
  address: "1 Main St",
  city: "Dover",
  state: "NH",
  latitude: 43.1979,
  longitude: -70.8737,
  min_age: 2,
  max_age: 5,
  price_min: null,
  price_max: null,
  is_free: true,
  indoor_outdoor: "indoor" as const,
  category: "Storytime" as const,
  registration_required: false,
  registration_url: null,
  image_url: null,
  source_name: "Test Public Library",
  source_url: "https://library.example.org/events",
  recurrence_frequency: "weekly" as const,
  day_of_week: 5,
  day_of_month: null,
  start_date: "2026-01-09",
  end_date: null,
  start_time: "10:30:00",
  duration_minutes: 30,
  time_zone: "America/New_York",
  is_active: true,
};

const event = {
  source_id: source.id,
  external_id: "fest@fixture",
  title: "Winter Festival",
  description: null,
  venue_name: "Test Public Library",
  address: "1 Main St",
  city: "Dover",
  state: "NH",
  latitude: 43.1979,
  longitude: -70.8737,
  start_datetime: "2026-01-24T15:00:00.000Z",
  end_datetime: null,
  min_age: null,
  max_age: null,
  price_min: null,
  price_max: null,
  is_free: true,
  indoor_outdoor: "indoor" as const,
  category: "Festival" as const,
  registration_required: false,
  registration_url: null,
  image_url: null,
  source_name: "Test Public Library",
  source_url: "https://library.example.org/events",
  last_verified_at: "2026-01-01T12:00:00.000Z",
};

describe("syncImport", () => {
  it("inserts unseen series and events as pending review and links exceptions", async () => {
    const { client, calls } = fakeSupabase({});
    const imported: NormalizedImport = {
      series: [series],
      events: [event],
      exceptions: [
        { external_id: "storytime@fixture", occurrence_date: "2026-04-03", reason: "Holiday" },
      ],
      warnings: [],
    };

    const result = await syncImport(client, source, imported);

    expect(result.seriesNew).toHaveLength(1);
    expect(result.eventsNew).toHaveLength(1);
    expect(result.seriesUpdated).toEqual([]);
    expect(calls.map((call) => [call.table, call.op])).toEqual([
      ["recurring_event_series", "insert"],
      ["recurring_event_exceptions", "upsert"],
      ["events", "insert"],
    ]);
    expect(calls[0].rows[0]).toMatchObject({ review_status: "pending_review" });
    expect(calls[1].rows[0]).toMatchObject({
      series_id: "recurring_event_series-1",
      occurrence_date: "2026-04-03",
    });
    expect(calls[2].rows[0]).toMatchObject({ status: "pending_review" });
  });

  it("refreshes changed existing rows without touching their review decision and skips unchanged ones", async () => {
    const { client, calls } = fakeSupabase({
      recurring_event_series: [
        { ...series, id: "s1", review_status: "approved", start_time: "10:00:00" },
      ],
      events: [
        {
          ...event,
          id: "e1",
          status: "published",
          start_datetime: "2026-01-24T15:00:00+00:00",
          last_verified_at: "2025-12-01T00:00:00+00:00",
        },
      ],
    });

    const result = await syncImport(client, source, {
      series: [series],
      events: [event],
      exceptions: [],
      warnings: [],
    });

    expect(result.seriesNew).toEqual([]);
    expect(result.seriesUpdated).toEqual([
      { id: "s1", title: "Friday Storytime", changedFields: ["start_time"] },
    ]);
    expect(result.eventsUpdated).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      table: "recurring_event_series",
      op: "upsert",
      onConflict: "source_id,external_id",
    });
    expect(calls[0].rows[0]).not.toHaveProperty("review_status");
    expect(calls[0].rows[0]).not.toHaveProperty("status");
  });
});
