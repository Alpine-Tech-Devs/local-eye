import { z } from "zod";

import { EVENT_CATEGORIES } from "../../events/types";
import { getTownBySlug, TOWNS } from "../../geo/towns";
import type { Database, Json } from "../../supabase/database.types";

export const USER_AGENT =
  "LocalEye-scout/1.0 (+https://github.com/Alpine-Tech-Devs/local-eye; family event calendar aggregator)";
export const DEFAULT_TIME_ZONE = "America/New_York";
export const MAX_BODY_BYTES = 4 * 1024 * 1024;
export const ONE_TIME_HORIZON_DAYS = 180;

export type SourceRow = Database["public"]["Tables"]["ingestion_sources"]["Row"];
export type SeriesInsert =
  Database["public"]["Tables"]["recurring_event_series"]["Insert"];
export type EventInsert = Database["public"]["Tables"]["events"]["Insert"];

export type SourceKind = "ics" | "jsonld" | "html" | "revize";
export type SourceStatus = "ok" | "changed" | "blocked_by_robots" | "error";

const townSlugs = TOWNS.map((town) => town.slug) as [string, ...string[]];

export const SourceDefaultsSchema = z.object({
  town: z.enum(townSlugs).optional(),
  venue_name: z.string().trim().min(1).optional(),
  address: z.string().trim().min(1).nullable().optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  category: z.enum(EVENT_CATEGORIES).optional(),
  is_free: z.boolean().optional(),
  indoor_outdoor: z.enum(["indoor", "outdoor", "either"]).optional(),
  min_age: z.number().nonnegative().nullable().optional(),
  max_age: z.number().nonnegative().nullable().optional(),
  registration_required: z.boolean().optional(),
  time_zone: z.string().trim().min(1).optional(),
});

export type SourceDefaults = z.infer<typeof SourceDefaultsSchema>;

export interface VenueDefaults {
  venue_name: string;
  address: string | null;
  city: string;
  state: string;
  latitude: number;
  longitude: number;
  category: (typeof EVENT_CATEGORIES)[number];
  is_free: boolean;
  indoor_outdoor: "indoor" | "outdoor" | "either";
  min_age: number | null;
  max_age: number | null;
  registration_required: boolean;
  time_zone: string;
}

export interface SourceConfig {
  id: string;
  name: string;
  url: string;
  kind: "auto" | SourceKind;
  defaults: VenueDefaults;
  titleFilters: string[] | null;
  lastContentHash: string | null;
}

/** Series row ready for insert, always carrying a source identity. */
export interface SeriesImport
  extends Omit<
    SeriesInsert,
    "id" | "created_at" | "updated_at" | "review_status"
  > {
  source_id: string;
  external_id: string;
}

/** One-time event row ready for insert, always carrying a source identity. */
export interface EventImport
  extends Omit<
    EventInsert,
    | "id"
    | "created_at"
    | "updated_at"
    | "status"
    | "recurring_series_id"
    | "recurrence_date"
  > {
  source_id: string;
  external_id: string;
}

export interface ExceptionImport {
  external_id: string;
  occurrence_date: string;
  reason: string;
}

export interface NormalizedImport {
  series: SeriesImport[];
  events: EventImport[];
  exceptions: ExceptionImport[];
  warnings: string[];
}

export function emptyImport(): NormalizedImport {
  return { series: [], events: [], exceptions: [], warnings: [] };
}

/**
 * Resolves the jsonb `defaults` column into full venue defaults. A `town`
 * slug is required so every event has a city, state, and map coordinates;
 * explicit latitude/longitude override the town centre.
 */
export function resolveSourceConfig(row: SourceRow): SourceConfig {
  const parsed = SourceDefaultsSchema.safeParse(row.defaults ?? {});
  if (!parsed.success) {
    throw new Error(
      `Source ${row.id} has invalid defaults: ${parsed.error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join("; ")}`,
    );
  }
  const defaults = parsed.data;
  const town = defaults.town ? getTownBySlug(defaults.town) : undefined;
  if (!town) {
    throw new Error(
      `Source ${row.id} needs defaults.town set to a slug from lib/geo/towns.ts.`,
    );
  }

  return {
    id: row.id,
    name: row.name,
    url: row.url,
    kind: row.kind as SourceConfig["kind"],
    defaults: {
      venue_name: defaults.venue_name ?? row.name,
      address: defaults.address ?? null,
      city: town.name,
      state: town.state,
      latitude: defaults.latitude ?? town.lat,
      longitude: defaults.longitude ?? town.lng,
      category: defaults.category ?? "Other",
      is_free: defaults.is_free ?? false,
      indoor_outdoor: defaults.indoor_outdoor ?? "either",
      min_age: defaults.min_age ?? null,
      max_age: defaults.max_age ?? null,
      registration_required: defaults.registration_required ?? false,
      time_zone: defaults.time_zone ?? DEFAULT_TIME_ZONE,
    },
    titleFilters:
      row.title_filters && row.title_filters.length > 0
        ? row.title_filters
        : null,
    lastContentHash: row.last_content_hash,
  };
}

export function matchesTitleFilters(
  title: string,
  filters: string[] | null,
): boolean {
  if (!filters) {
    return true;
  }
  const normalized = title.toLowerCase();
  return filters.some((filter) => normalized.includes(filter.toLowerCase()));
}

export function toJson(value: unknown): Json {
  return JSON.parse(JSON.stringify(value)) as Json;
}
