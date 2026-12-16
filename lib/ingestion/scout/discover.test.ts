import { describe, expect, it } from "vitest";

import {
  contentHash,
  discoverIcsLinks,
  looksLikeIcs,
  parseJsonLdEvents,
} from "./discover";
import { FIXED_NOW, makeSourceConfig } from "./test-helpers";

describe("looksLikeIcs", () => {
  it("detects calendars by content type or body", () => {
    expect(looksLikeIcs("", "text/calendar; charset=utf-8")).toBe(true);
    expect(looksLikeIcs("BEGIN:VCALENDAR\nVERSION:2.0", "text/plain")).toBe(true);
    expect(looksLikeIcs("<html>", "text/html")).toBe(false);
  });
});

describe("discoverIcsLinks", () => {
  it("prefers alternate calendar links, resolves relative and webcal URLs, and drops http", () => {
    const html = `
      <html><head>
        <link rel="alternate" type="text/calendar" title="Events" href="/events/feed.ics">
      </head><body>
        <a href="webcal://library.example.org/calendar/ical/all">Subscribe</a>
        <a href="https://cdn.example.org/export.ics?x=1&amp;y=2">Download</a>
        <a href="http://insecure.example.org/feed.ics">Old</a>
        <a href="/events/2026/winter-fest">Winter Fest</a>
      </body></html>`;
    expect(discoverIcsLinks(html, "https://library.example.org/events")).toEqual([
      "https://library.example.org/events/feed.ics",
      "https://library.example.org/calendar/ical/all",
      "https://cdn.example.org/export.ics?x=1&y=2",
    ]);
  });
});

describe("parseJsonLdEvents", () => {
  const html = `
    <script type="application/ld+json">
    {
      "@context": "https://schema.org",
      "@graph": [
        {
          "@type": "ChildrensEvent",
          "@id": "https://museum.example.org/events/dino-day",
          "name": "Dino Day",
          "description": "Fossils and fun for ages 4-10.",
          "startDate": "2026-02-14T10:00:00-05:00",
          "endDate": "2026-02-14T15:00:00-05:00",
          "url": "https://museum.example.org/events/dino-day",
          "image": "https://museum.example.org/dino.jpg",
          "location": {
            "@type": "Place",
            "name": "Discovery Hall",
            "address": {"@type": "PostalAddress", "streetAddress": "6 Washington St"},
            "geo": {"@type": "GeoCoordinates", "latitude": "43.1", "longitude": "-70.8"}
          },
          "offers": [{"@type": "Offer", "price": "12", "url": "https://tickets.example.org/dino"}]
        },
        {
          "@type": "Event",
          "name": "Cancelled Thing",
          "startDate": "2026-02-20T10:00:00-05:00",
          "eventStatus": "https://schema.org/EventCancelled"
        },
        {
          "@type": "Event",
          "name": "Free Concert",
          "startDate": "2026-03-01T13:00:00-05:00",
          "isAccessibleForFree": true
        },
        {
          "@type": "Event",
          "name": "Too Far Away",
          "startDate": "2027-03-01T13:00:00-05:00"
        },
        {"@type": "Organization", "name": "The Museum"}
      ]
    }
    </script>
    <script type="application/ld+json">not json</script>`;

  it("maps schema.org events to pending one-time events using page data over defaults", () => {
    const result = parseJsonLdEvents(html, makeSourceConfig({ id: "museum" }), {
      now: FIXED_NOW,
    });
    expect(result.events.map((event) => event.title)).toEqual(["Dino Day", "Free Concert"]);
    expect(result.events[0]).toMatchObject({
      source_id: "museum",
      external_id: "https://museum.example.org/events/dino-day",
      venue_name: "Discovery Hall",
      address: "6 Washington St",
      latitude: 43.1,
      longitude: -70.8,
      start_datetime: "2026-02-14T15:00:00.000Z",
      end_datetime: "2026-02-14T20:00:00.000Z",
      min_age: 4,
      max_age: 10,
      price_min: 12,
      price_max: 12,
      is_free: false,
      registration_required: true,
      registration_url: "https://tickets.example.org/dino",
      image_url: "https://museum.example.org/dino.jpg",
      source_url: "https://museum.example.org/events/dino-day",
    });
    expect(result.events[1]).toMatchObject({
      is_free: true,
      venue_name: "Test Public Library",
      category: "Music",
    });
    expect(result.events[1].external_id).toMatch(/^[0-9a-f]{32}$/);
    expect(result.warnings).toEqual(["Skipped a JSON-LD block that was not valid JSON."]);
  });
});

describe("contentHash", () => {
  it("ignores scripts, markup and whitespace but notices text changes", () => {
    const a = contentHash("<html><script>var t=1</script><p>Storytime  Friday</p></html>");
    const b = contentHash("<html><script>var t=2</script><div>Storytime\nFriday</div></html>");
    const c = contentHash("<html><p>Storytime Saturday</p></html>");
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});
