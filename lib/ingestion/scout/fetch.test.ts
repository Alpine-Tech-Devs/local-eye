import { describe, expect, it, vi } from "vitest";

import { PoliteFetcher, RobotsBlockedError } from "./fetch";
import { USER_AGENT } from "./types";

function fakeFetch(routes: Record<string, { status?: number; body?: string; type?: string }>) {
  return vi.fn(async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const route = routes[url];
    if (!route) {
      return new Response("missing", { status: 404 });
    }
    return new Response(route.body ?? "", {
      status: route.status ?? 200,
      headers: { "content-type": route.type ?? "text/html" },
    });
  }) as unknown as typeof fetch;
}

const noSleep = () => Promise.resolve();

describe("PoliteFetcher", () => {
  it("fetches allowed pages with an identifying user agent", async () => {
    const fetcher = fakeFetch({
      "https://a.example/robots.txt": { body: "User-agent: *\nDisallow: /private" },
      "https://a.example/events": { body: "<html>hi</html>" },
    });
    const polite = new PoliteFetcher({ fetcher, sleep: noSleep });
    const doc = await polite.fetchDocument("https://a.example/events");
    expect(doc.body).toBe("<html>hi</html>");
    const [, init] = (fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls[1] as [unknown, RequestInit];
    expect((init.headers as Record<string, string>)["User-Agent"]).toBe(USER_AGENT);
  });

  it("refuses paths disallowed by robots.txt unless told the URL is a configured subscription feed", async () => {
    const make = () =>
      new PoliteFetcher({
        fetcher: fakeFetch({
          "https://a.example/robots.txt": { body: "User-agent: *\nDisallow: /private" },
          "https://a.example/private/feed.ics": { body: "BEGIN:VCALENDAR", type: "text/calendar" },
        }),
        sleep: noSleep,
      });
    await expect(make().fetchDocument("https://a.example/private/feed.ics")).rejects.toBeInstanceOf(
      RobotsBlockedError,
    );
    await expect(
      make().fetchDocument("https://a.example/private/feed.ics", { respectRobots: false }),
    ).resolves.toMatchObject({ body: "BEGIN:VCALENDAR" });
  });

  it("treats a missing robots.txt as permission and an unreadable one as a block", async () => {
    const missing = new PoliteFetcher({
      fetcher: fakeFetch({ "https://a.example/events": { body: "ok" } }),
      sleep: noSleep,
    });
    await expect(missing.fetchDocument("https://a.example/events")).resolves.toMatchObject({ body: "ok" });

    const broken = new PoliteFetcher({
      fetcher: fakeFetch({
        "https://b.example/robots.txt": { status: 503 },
        "https://b.example/events": { body: "ok" },
      }),
      sleep: noSleep,
    });
    await expect(broken.fetchDocument("https://b.example/events")).rejects.toBeInstanceOf(RobotsBlockedError);
  });

  it("waits between requests to the same host, honouring Crawl-delay up to the cap", async () => {
    const sleep = vi.fn<(ms: number) => Promise<void>>(() => Promise.resolve());
    const polite = new PoliteFetcher({
      fetcher: fakeFetch({
        "https://a.example/robots.txt": { body: "User-agent: *\nCrawl-delay: 3" },
        "https://a.example/one": { body: "1" },
        "https://a.example/two": { body: "2" },
      }),
      sleep,
      minDelayMs: 1000,
    });
    await polite.fetchDocument("https://a.example/one");
    await polite.fetchDocument("https://a.example/two");
    const waits = sleep.mock.calls.map(([ms]) => ms);
    expect(waits.length).toBeGreaterThanOrEqual(2);
    expect(Math.max(...waits)).toBeLessThanOrEqual(3000);
    expect(Math.max(...waits)).toBeGreaterThan(1000);
  });

  it("only fetches public https URLs", async () => {
    const polite = new PoliteFetcher({ fetcher: fakeFetch({}), sleep: noSleep });
    await expect(polite.fetchDocument("http://a.example/")).rejects.toThrow(/HTTPS/);
    await expect(polite.fetchDocument("https://user:pw@a.example/")).rejects.toThrow(/HTTPS/);
  });
});
