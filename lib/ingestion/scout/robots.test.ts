import { describe, expect, it } from "vitest";

import { parseRobots } from "./robots";

describe("parseRobots", () => {
  it("allows everything when no group applies", () => {
    expect(parseRobots("").isAllowed("https://a.example/events")).toBe(true);
    expect(
      parseRobots("User-agent: Googlebot\nDisallow: /").isAllowed(
        "https://a.example/events",
      ),
    ).toBe(true);
  });

  it("uses the wildcard group and longest-match precedence with Allow winning ties", () => {
    const robots = parseRobots(
      [
        "User-agent: *",
        "Disallow: /admin/",
        "Disallow: /events/private",
        "Allow: /events/private/open",
        "Allow: /admin/",
      ].join("\n"),
    );
    expect(robots.isAllowed("https://a.example/events")).toBe(true);
    expect(robots.isAllowed("https://a.example/events/private/2026")).toBe(false);
    expect(robots.isAllowed("https://a.example/events/private/open/day")).toBe(true);
    expect(robots.isAllowed("https://a.example/admin/x")).toBe(true);
  });

  it("prefers the most specific matching user-agent group", () => {
    const robots = parseRobots(
      [
        "User-agent: *",
        "Disallow: /",
        "",
        "User-agent: LocalEye-scout",
        "Allow: /events",
        "Crawl-delay: 5",
      ].join("\n"),
    );
    expect(robots.isAllowed("https://a.example/events/feed.ics")).toBe(true);
    expect(robots.isAllowed("https://a.example/other")).toBe(true);
    expect(robots.crawlDelaySeconds).toBe(5);
  });

  it("supports * wildcards and $ anchors", () => {
    const robots = parseRobots(
      ["User-agent: *", "Disallow: /*.pdf$", "Disallow: /search?*q="].join("\n"),
    );
    expect(robots.isAllowed("https://a.example/files/flyer.pdf")).toBe(false);
    expect(robots.isAllowed("https://a.example/files/flyer.pdf.html")).toBe(true);
    expect(robots.isAllowed("https://a.example/search?page=1&q=kids")).toBe(false);
    expect(robots.isAllowed("https://a.example/search?page=1")).toBe(true);
  });

  it("applies a block to every agent listed above it", () => {
    const robots = parseRobots(
      ["User-agent: Foo", "User-agent: *", "Disallow: /feed"].join("\n"),
    );
    expect(robots.isAllowed("https://a.example/feed")).toBe(false);
  });
});
