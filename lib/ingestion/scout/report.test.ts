import { describe, expect, it } from "vitest";

import { hasReviewWork, renderReport } from "./report";
import type { SourceReport } from "./scan";
import { FIXED_NOW } from "./test-helpers";

function report(overrides: Partial<SourceReport>): SourceReport {
  return {
    sourceId: "test-library",
    sourceName: "Test Public Library",
    url: "https://library.example.org/events",
    status: "ok",
    detectedKind: "ics",
    feedUrl: "https://library.example.org/events/feed.ics",
    sync: { seriesNew: [], seriesUpdated: [], eventsNew: [], eventsUpdated: [] },
    warnings: [],
    error: null,
    ...overrides,
  };
}

describe("renderReport", () => {
  it("lists new series and events with approval SQL, problems, and quiet sources", () => {
    const markdown = renderReport(
      [
        report({
          sync: {
            seriesNew: [
              {
                id: "11111111-1111-1111-1111-111111111111",
                source_id: "test-library",
                external_id: "a",
                title: "Friday Storytime",
                venue_name: "Test Public Library",
                city: "Dover",
                state: "NH",
                latitude: 1,
                longitude: 1,
                category: "Storytime",
                source_name: "Test Public Library",
                source_url: "https://library.example.org/events",
                recurrence_frequency: "weekly",
                day_of_week: 5,
                day_of_month: null,
                start_date: "2026-01-09",
                end_date: null,
                start_time: "10:30:00",
                duration_minutes: 30,
                min_age: 2,
                max_age: 5,
              },
            ],
            seriesUpdated: [],
            eventsNew: [
              {
                id: "22222222-2222-2222-2222-222222222222",
                source_id: "test-library",
                external_id: "b",
                title: "Winter | Festival",
                venue_name: "Test Public Library",
                city: "Dover",
                state: "NH",
                latitude: 1,
                longitude: 1,
                category: "Festival",
                source_name: "Test Public Library",
                source_url: "https://library.example.org/events/winter",
                start_datetime: "2026-01-24T15:00:00.000Z",
                min_age: null,
                max_age: null,
              },
            ],
            eventsUpdated: [{ id: "e9", title: "LEGO Club", changedFields: ["start_datetime"] }],
          },
        }),
        report({ sourceId: "blocked-farm", sourceName: "Blocked Farm", status: "blocked_by_robots", detectedKind: null }),
        report({ sourceId: "quiet-museum", sourceName: "Quiet Museum", detectedKind: "jsonld" }),
        report({ sourceId: "changed-page", sourceName: "Changed Page", status: "changed", detectedKind: "html" }),
      ],
      { now: FIXED_NOW },
    );

    expect(markdown).toContain("**2 new items to review** across 2 sources; 1 problem; 1 quiet.");
    expect(markdown).toContain("| Friday Storytime | Fridays 10:30 am (30 min) | 2026-01-09 | open | 2–5 | Storytime |");
    expect(markdown).toContain("| Winter \\| Festival | Sat Jan 24, 2026 10:00 AM | — | Festival |");
    expect(markdown).toContain("✏️ event “LEGO Club” — changed start_datetime");
    expect(markdown).toContain("**Blocked Farm** (`blocked-farm`): 🚫 blocked by robots.txt");
    expect(markdown).toContain("👀 **Page changed**");
    expect(markdown).toContain("`quiet-museum` (jsonld)");
    expect(markdown).toContain(
      "update public.recurring_event_series set review_status = 'approved'\nwhere id in ('11111111-1111-1111-1111-111111111111');",
    );
    expect(markdown).toContain(
      "update public.events set status = 'published'\nwhere id in ('22222222-2222-2222-2222-222222222222');",
    );
  });

  it("treats changed pages and updates as review work but quiet sources as none", () => {
    expect(hasReviewWork(report({}))).toBe(false);
    expect(hasReviewWork(report({ status: "changed" }))).toBe(true);
    expect(
      hasReviewWork(
        report({
          sync: {
            seriesNew: [],
            seriesUpdated: [{ id: "x", title: "y", changedFields: ["title"] }],
            eventsNew: [],
            eventsUpdated: [],
          },
        }),
      ),
    ).toBe(true);
  });
});
