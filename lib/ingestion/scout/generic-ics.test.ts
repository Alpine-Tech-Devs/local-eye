import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { inferCategory, parseAgeRange, parseGenericIcs } from "./generic-ics";
import { FIXED_NOW, makeSourceConfig } from "./test-helpers";

const CALENDAR = readFileSync(
  resolve(process.cwd(), "lib/ingestion/fixtures/generic-library.ics"),
  "utf8",
);

describe("parseGenericIcs", () => {
  const result = parseGenericIcs(CALENDAR, makeSourceConfig(), { now: FIXED_NOW });
  const seriesById = new Map(result.series.map((s) => [s.external_id, s]));
  const eventsById = new Map(result.events.map((e) => [e.external_id, e]));

  it("turns a simple weekly rule into one series with the local time and UNTIL date", () => {
    const storytime = seriesById.get("friday-storytime@fixture");
    expect(storytime).toMatchObject({
      source_id: "test-library",
      title: "Friday Storytime",
      recurrence_frequency: "weekly",
      day_of_week: 5,
      start_date: "2026-01-09",
      end_date: "2026-05-29",
      start_time: "10:30:00",
      duration_minutes: 30,
      time_zone: "America/New_York",
      is_active: true,
      category: "Storytime",
      min_age: 2,
      max_age: 5,
      is_free: true,
      source_url: "https://library.example.org/events/friday-storytime",
      venue_name: "Test Public Library",
      city: "Dover",
      state: "NH",
    });
  });

  it("records EXDATEs as series exceptions", () => {
    expect(result.exceptions).toEqual([
      {
        external_id: "friday-storytime@fixture",
        occurrence_date: "2026-04-03",
        reason: "Excluded by Test Public Library calendar.",
      },
    ]);
  });

  it("splits a multi-day weekly rule into one series per weekday and reads floating times in the source zone", () => {
    const monday = seriesById.get("baby-lapsit@fixture#MO");
    const wednesday = seriesById.get("baby-lapsit@fixture#WE");
    expect(monday).toMatchObject({ day_of_week: 1, start_time: "10:00:00", min_age: 0 });
    expect(monday?.max_age).toBeCloseTo(1.5);
    expect(wednesday).toMatchObject({ day_of_week: 3, start_time: "10:00:00" });
  });

  it("supports monthly BYMONTHDAY rules and open-ended age ranges", () => {
    expect(seriesById.get("lego-club@fixture")).toMatchObject({
      recurrence_frequency: "monthly",
      day_of_month: 5,
      day_of_week: null,
      min_age: 6,
      max_age: null,
      category: "Arts & Crafts",
    });
  });

  it("keeps cancelled recurring entries as inactive series", () => {
    expect(seriesById.get("cancelled-series@fixture")?.is_active).toBe(false);
  });

  it("expands rules the series model cannot store into dated events", () => {
    const biweekly = result.events.filter((e) =>
      e.external_id.startsWith("teen-game-night@fixture@"),
    );
    expect(biweekly.map((e) => e.external_id)).toEqual([
      "teen-game-night@fixture@2026-01-08",
      "teen-game-night@fixture@2026-01-22",
      "teen-game-night@fixture@2026-02-05",
    ]);
    expect(biweekly[0]).toMatchObject({
      start_datetime: "2026-01-08T23:00:00.000Z",
      end_datetime: "2026-01-09T01:00:00.000Z",
    });
    expect(seriesById.has("adult-book-club@fixture")).toBe(false);
    expect(
      result.events.some((e) => e.external_id.startsWith("adult-book-club@fixture@")),
    ).toBe(true);
    expect(result.warnings.join("\n")).toMatch(/Teen Game Night.*expanded 3 dated events/);
  });

  it("imports upcoming one-time events, strips HTML, and ignores past or far-future ones", () => {
    expect(eventsById.get("winter-fest@fixture")).toMatchObject({
      title: "Winter Festival",
      description: "Sledding, cocoa & crafts.\nAll ages welcome.",
      start_datetime: "2026-01-24T15:00:00.000Z",
      end_datetime: "2026-01-24T19:00:00.000Z",
      category: "Festival",
      source_url: "https://library.example.org/events/winter-fest",
      last_verified_at: FIXED_NOW.toISOString(),
    });
    expect(eventsById.has("already-happened@fixture")).toBe(false);
    expect(eventsById.has("far-future@fixture")).toBe(false);
    expect(eventsById.has("cancelled-in-title@fixture")).toBe(false);
  });

  it("spans all-day events from local midnight to the exclusive DTEND", () => {
    expect(eventsById.get("all-day-book-sale@fixture")).toMatchObject({
      start_datetime: "2026-02-01T05:00:00.000Z",
      end_datetime: "2026-02-03T04:59:00.000Z",
    });
  });

  it("skips RECURRENCE-ID overrides with a warning instead of duplicating the series", () => {
    expect(result.series.filter((s) => s.external_id === "friday-storytime@fixture")).toHaveLength(1);
    expect(result.warnings.join("\n")).toMatch(/modified instance of "Friday Storytime/);
  });

  it("applies title filters case-insensitively", () => {
    const filtered = parseGenericIcs(
      CALENDAR,
      makeSourceConfig({ titleFilters: ["storytime"] }),
      { now: FIXED_NOW },
    );
    expect(filtered.series.map((s) => s.title).sort()).toEqual([
      "Friday Storytime",
      "Retired Storytime",
    ]);
    expect(filtered.events).toHaveLength(0);
  });

  it("rejects text that is not a calendar", () => {
    expect(() => parseGenericIcs("<html></html>", makeSourceConfig())).toThrow(
      /Could not parse ICS/,
    );
  });
});

describe("parseAgeRange", () => {
  it("reads year and month ranges, plus ranges, and birth-to ranges", () => {
    expect(parseAgeRange("for ages 3 – 5 years")).toEqual({ min_age: 3, max_age: 5 });
    expect(parseAgeRange("Ages 6-18 months")).toEqual({ min_age: 0.5, max_age: 1.5 });
    expect(parseAgeRange("Ages 8+")).toEqual({ min_age: 8, max_age: null });
    expect(parseAgeRange("Birth to 2 years")).toEqual({ min_age: 0, max_age: 2 });
    expect(parseAgeRange("No ages here")).toBeNull();
  });
});

describe("inferCategory", () => {
  it("prefers title keywords and falls back to the source default", () => {
    expect(inferCategory("Toddler Story Time", "Other")).toBe("Storytime");
    expect(inferCategory("Pumpkin Patch Hayride", "Other")).toBe("Farm");
    expect(inferCategory("Daylight Saving Time starts", "Other")).toBe("Other");
    expect(inferCategory("Quarterly Meeting", "Community Event")).toBe("Community Event");
  });
});
