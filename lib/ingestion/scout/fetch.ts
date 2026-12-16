import { parseRobots, type RobotsPolicy } from "./robots";
import { MAX_BODY_BYTES, USER_AGENT } from "./types";

export class RobotsBlockedError extends Error {
  constructor(url: string) {
    super(`robots.txt disallows fetching ${url}`);
    this.name = "RobotsBlockedError";
  }
}

export interface FetchedDocument {
  url: string;
  contentType: string;
  body: string;
}

export interface PoliteFetcherOptions {
  fetcher?: typeof fetch;
  minDelayMs?: number;
  maxCrawlDelayMs?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

function assertPublicHttps(url: URL) {
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error(`Only public HTTPS URLs are fetched: ${url}`);
  }
}

async function readBoundedText(response: Response): Promise<string> {
  const lengthHeader = Number(response.headers.get("content-length") ?? 0);
  if (lengthHeader > MAX_BODY_BYTES) {
    throw new Error(`Response exceeds ${MAX_BODY_BYTES} bytes.`);
  }
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength > MAX_BODY_BYTES) {
    throw new Error(`Response exceeds ${MAX_BODY_BYTES} bytes.`);
  }
  return new TextDecoder("utf-8").decode(buffer);
}

/**
 * Fetches public pages on behalf of the scout: identifies itself, honours
 * robots.txt (including Crawl-delay), rate-limits per host, and refuses
 * anything that is not plain public HTTPS.
 */
export class PoliteFetcher {
  private readonly fetcher: typeof fetch;
  private readonly minDelayMs: number;
  private readonly maxCrawlDelayMs: number;
  private readonly timeoutMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly robotsCache = new Map<string, Promise<RobotsPolicy | null>>();
  private readonly lastRequestAt = new Map<string, number>();

  constructor(options: PoliteFetcherOptions = {}) {
    this.fetcher = options.fetcher ?? fetch;
    this.minDelayMs = options.minDelayMs ?? 1000;
    this.maxCrawlDelayMs = options.maxCrawlDelayMs ?? 10_000;
    this.timeoutMs = options.timeoutMs ?? 20_000;
    this.sleep = options.sleep ?? defaultSleep;
  }

  /**
   * Fetches one document. `respectRobots: false` is reserved for calendar
   * subscription URLs a human explicitly configured; the scout then behaves
   * like a calendar app polling a feed rather than a crawler.
   */
  async fetchDocument(
    target: string | URL,
    options: { respectRobots?: boolean } = {},
  ): Promise<FetchedDocument> {
    const url = typeof target === "string" ? new URL(target) : target;
    assertPublicHttps(url);

    let crawlDelayMs = 0;
    if (options.respectRobots ?? true) {
      const robots = await this.robotsFor(url.origin);
      // A robots.txt that could not be read (network error / 5xx) is treated
      // as "do not crawl" so a flaky site never gets hammered by mistake.
      if (robots === null || !robots.isAllowed(url)) {
        throw new RobotsBlockedError(url.toString());
      }
      crawlDelayMs = Math.min(
        (robots.crawlDelaySeconds ?? 0) * 1000,
        this.maxCrawlDelayMs,
      );
    }
    await this.waitForHost(url.host, Math.max(this.minDelayMs, crawlDelayMs));

    const response = await this.fetcher(url, {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "text/calendar, text/html, application/ld+json;q=0.9, */*;q=0.5",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} fetching ${url}`);
    }
    const finalUrl = new URL(response.url || url.toString());
    assertPublicHttps(finalUrl);
    return {
      url: finalUrl.toString(),
      contentType: response.headers.get("content-type") ?? "",
      body: await readBoundedText(response),
    };
  }

  private robotsFor(origin: string): Promise<RobotsPolicy | null> {
    let cached = this.robotsCache.get(origin);
    if (!cached) {
      cached = this.loadRobots(origin);
      this.robotsCache.set(origin, cached);
    }
    return cached;
  }

  private async loadRobots(origin: string): Promise<RobotsPolicy | null> {
    const robotsUrl = new URL("/robots.txt", origin);
    await this.waitForHost(robotsUrl.host, this.minDelayMs);
    try {
      const response = await this.fetcher(robotsUrl, {
        headers: { "User-Agent": USER_AGENT },
        redirect: "follow",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (response.status === 404 || response.status === 410) {
        return parseRobots("");
      }
      if (response.status >= 400 && response.status < 500) {
        return parseRobots("");
      }
      if (!response.ok) {
        return null;
      }
      return parseRobots(await readBoundedText(response));
    } catch {
      return null;
    }
  }

  private async waitForHost(host: string, delayMs: number) {
    const last = this.lastRequestAt.get(host);
    if (last !== undefined) {
      const elapsed = Date.now() - last;
      if (elapsed < delayMs) {
        await this.sleep(delayMs - elapsed);
      }
    }
    this.lastRequestAt.set(host, Date.now());
  }
}
