import type { SourceConfig, SourceRow } from "./types";

export const FIXED_NOW = new Date("2026-01-01T12:00:00.000Z");

export function makeSourceRow(overrides: Partial<SourceRow> = {}): SourceRow {
  return {
    id: "test-library",
    name: "Test Public Library",
    url: "https://library.example.org/events",
    kind: "auto",
    defaults: {
      town: "dover",
      venue_name: "Test Public Library",
      address: "1 Main St",
      category: "Educational",
      is_free: true,
      indoor_outdoor: "indoor",
    },
    title_filters: null,
    enabled: true,
    notes: null,
    last_fetched_at: null,
    last_content_hash: null,
    last_status: null,
    last_error: null,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

export function makeSourceConfig(
  overrides: Partial<SourceConfig> = {},
): SourceConfig {
  return {
    id: "test-library",
    name: "Test Public Library",
    url: "https://library.example.org/events",
    kind: "auto",
    defaults: {
      venue_name: "Test Public Library",
      address: "1 Main St",
      city: "Dover",
      state: "NH",
      latitude: 43.1979,
      longitude: -70.8737,
      category: "Educational",
      is_free: true,
      indoor_outdoor: "indoor",
      min_age: null,
      max_age: null,
      registration_required: false,
      time_zone: "America/New_York",
    },
    titleFilters: null,
    lastContentHash: null,
    ...overrides,
  };
}
