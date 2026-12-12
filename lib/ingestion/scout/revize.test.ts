import { describe, expect, it } from "vitest";

import { parseGenericIcs } from "./generic-ics";
import { detectRevizeCalendar, revizeJsonToIcs } from "./revize";
import { makeSourceConfig } from "./test-helpers";

const PAGE = `
<html><head>
<script>RZ.protocolRelativeRevizeBaseUrl='//cms6.revize.com'</script>
<link href="/revize/plugins/revize_calendar/core/main.css" rel="stylesheet">
</head><body><script>RZ.webspace = 'berwicklibrary';</script></body></html>`;

// Shapes copied from southberwickmaine.org's calendar_data_handler.php output.
const PAYLOAD = [
  {
    id: "401",
    title: "Littles' Storytime",
    start: "2026-09-24T10:30:00",
    end: "2026-09-24T11:15:00",
    desc: "%3Cp%3EThursdays%3C%2Fp%3E%0A%3Cp%3EStories%2C%20songs%2C%20and%20toys.%20Designed%20for%20ages%200-2.%3C%2Fp%3E",
    url: "",
    location: "",
    rrule:
      "DTSTART:20260924T103000\nRDATE:20260924T103000\nRRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=TH;UNTIL=20261218T000000\nEXDATE:20261126T103000",
  },
  {
    id: "290",
    title: "Friends of the Library Meeting",
    start: "2025-10-28T18:00:00",
    end: "2025-10-28T19:00:00",
    rrule:
      "DTSTART:20251028T180000\nRRULE:FREQ=MONTHLY;INTERVAL=1;BYSETPOS=1;BYDAY=TU\nEXDATE:20261223T180000",
  },
  {
    id: "24",
    title: "Pre-K Storytime",
    start: "2023-01-18T10:30:00",
    end: "2023-01-18T11:00:00",
    rrule: "RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=WE;UNTIL=20230524T000000",
  },
  {
    id: "445",
    title: "Virtual Author Talk: Jeff Kinney",
    start: "2027-01-07T16:00:00",
    end: "2027-01-07T17:00:00",
    url: "https://libraryc.org/southberwick/kinney",
  },
  { id: "", title: "Broken", start: "nope" },
];

describe("detectRevizeCalendar", () => {
  it("builds the data endpoint from the page's RZ globals", () => {
    expect(
      detectRevizeCalendar(PAGE, "https://southberwickmaine.org/library/calendar.php"),
    ).toEqual({
      webspace: "berwicklibrary",
      dataUrl:
        "https://southberwickmaine.org/library/_assets_/plugins/revizeCalendar/calendar_data_handler.php?webspace=berwicklibrary&relative_revize_url=%2F%2Fcms6.revize.com&protocol=https%3A",
    });
  });

  it("returns null for pages that are not Revize calendars", () => {
    expect(detectRevizeCalendar("<html>RZ.webspace = 'x'</html>", "https://a.example/")).toBeNull();
  });
});

describe("revizeJsonToIcs + parseGenericIcs", () => {
  const now = new Date("2026-12-11T17:00:00.000Z");
  const { ics, warnings } = revizeJsonToIcs(PAYLOAD);
  const result = parseGenericIcs(ics, makeSourceConfig({ id: "south-berwick" }), { now });

  it("keeps RRULE/EXDATE lines and drops the duplicated DTSTART/RDATE", () => {
    expect(ics).toContain("UID:401@revize");
    expect(ics).toContain("RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=TH;UNTIL=20261218T000000");
    expect(ics).toContain("EXDATE:20261126T103000");
    expect(ics).not.toContain("RDATE:");
    expect(ics.match(/DTSTART:20260924T103000/g)).toHaveLength(1);
    expect(warnings).toEqual(["Skipped a Revize entry with no id, title, or start (Broken)."]);
  });

  it("produces a weekly storytime series with the decoded description and its exception", () => {
    const storytime = result.series.find((s) => s.external_id === "401@revize");
    expect(storytime).toMatchObject({
      title: "Littles' Storytime",
      recurrence_frequency: "weekly",
      day_of_week: 4,
      start_time: "10:30:00",
      duration_minutes: 45,
      start_date: "2026-09-24",
      end_date: "2026-12-18",
      min_age: 0,
      max_age: 2,
      category: "Storytime",
      description: "Thursdays\nStories, songs, and toys. Designed for ages 0-2.",
    });
    expect(result.exceptions).toContainEqual({
      external_id: "401@revize",
      occurrence_date: "2026-11-26",
      reason: "Excluded by Test Public Library calendar.",
    });
  });

  it("skips series that already ended and expands unsupported monthly rules", () => {
    expect(result.series.some((s) => s.external_id === "24@revize")).toBe(false);
    expect(result.warnings).toContain("Ignored 1 recurring entry that already ended.");
    const meetings = result.events.filter((e) => e.external_id.startsWith("290@revize@"));
    expect(meetings.length).toBeGreaterThan(0);
    expect(meetings.map((e) => e.external_id)).not.toContain("290@revize@2026-12-23");
  });

  it("imports upcoming one-time entries with their own link", () => {
    expect(result.events.find((e) => e.external_id === "445@revize")).toMatchObject({
      title: "Virtual Author Talk: Jeff Kinney",
      start_datetime: "2027-01-07T21:00:00.000Z",
      source_url: "https://libraryc.org/southberwick/kinney",
    });
  });
});
