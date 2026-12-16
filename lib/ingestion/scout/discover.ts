import { createHash } from "node:crypto";

import { inferCategory, normalizeDescription, parseAgeRange } from "./generic-ics";
import {
  emptyImport,
  matchesTitleFilters,
  ONE_TIME_HORIZON_DAYS,
  type NormalizedImport,
  type SourceConfig,
} from "./types";

export function looksLikeIcs(body: string, contentType = ""): boolean {
  return (
    /text\/calendar/i.test(contentType) ||
    /^\s*BEGIN:VCALENDAR/m.test(body.slice(0, 2000))
  );
}

function decodeAttribute(value: string): string {
  return value
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'");
}

function resolveFeedUrl(href: string, baseUrl: string): string | null {
  try {
    const raw = decodeAttribute(href).trim().replace(/^webcal:\/\//i, "https://");
    const url = new URL(raw, baseUrl);
    if (url.protocol !== "https:") {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

const FEED_HREF_PATTERN =
  /\.ics(?:[?#]|$)|[?&](?:ical|format=ical|outputType=ical|feed=ical)|\/ical\b|\/export\/ics|\/feed\/ics|\/events\/feed\/ics|\/calendar\/ical|\/\?ical=1|tribe-bar-date|webcal:/i;

/**
 * Finds iCalendar feeds advertised on an HTML page, preferring explicit
 * `<link rel="alternate" type="text/calendar">` tags over `.ics` anchors.
 */
export function discoverIcsLinks(html: string, baseUrl: string): string[] {
  const found = new Set<string>();

  for (const match of html.matchAll(/<link\b([^>]*)>/gi)) {
    const attributes = match[1];
    if (!/type\s*=\s*["']?text\/calendar/i.test(attributes)) {
      continue;
    }
    const href = attributes.match(/href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const value = href?.[1] ?? href?.[2] ?? href?.[3];
    const resolved = value ? resolveFeedUrl(value, baseUrl) : null;
    if (resolved) {
      found.add(resolved);
    }
  }

  for (const match of html.matchAll(
    /<a\b[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>/gi,
  )) {
    const value = match[1] ?? match[2] ?? match[3];
    if (!value || !FEED_HREF_PATTERN.test(value)) {
      continue;
    }
    const resolved = resolveFeedUrl(value, baseUrl);
    if (resolved) {
      found.add(resolved);
    }
  }

  return [...found];
}

type JsonLdNode = Record<string, unknown>;

function flattenJsonLd(value: unknown, out: JsonLdNode[] = []): JsonLdNode[] {
  if (Array.isArray(value)) {
    for (const item of value) {
      flattenJsonLd(item, out);
    }
  } else if (value && typeof value === "object") {
    const node = value as JsonLdNode;
    out.push(node);
    if (node["@graph"]) {
      flattenJsonLd(node["@graph"], out);
    }
  }
  return out;
}

function isEventNode(node: JsonLdNode): boolean {
  const type = node["@type"];
  const types = Array.isArray(type) ? type : [type];
  return types.some(
    (candidate) =>
      typeof candidate === "string" &&
      (candidate === "Event" || /(^|\/)[A-Za-z]*Event$/.test(candidate)),
  );
}

function text(value: unknown): string | null {
  if (typeof value === "string") {
    return value.trim() || null;
  }
  if (value && typeof value === "object" && "@value" in value) {
    return text((value as JsonLdNode)["@value"]);
  }
  return null;
}

function firstObject(value: unknown): JsonLdNode | null {
  if (Array.isArray(value)) {
    return firstObject(value[0]);
  }
  return value && typeof value === "object" ? (value as JsonLdNode) : null;
}

function httpsUrl(value: unknown): string | null {
  const raw = text(value) ?? text(firstObject(value)?.url);
  if (!raw) {
    return null;
  }
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

function parseDate(value: unknown): Date | null {
  const raw = text(value);
  if (!raw) {
    return null;
  }
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function priceInfo(offers: unknown): {
  price_min: number | null;
  price_max: number | null;
  is_free: boolean | null;
  registration_url: string | null;
} {
  const list = Array.isArray(offers) ? offers : offers ? [offers] : [];
  const prices: number[] = [];
  let registrationUrl: string | null = null;
  for (const offer of list) {
    const node = firstObject(offer);
    if (!node) {
      continue;
    }
    const price = Number(text(node.price) ?? text(node.lowPrice) ?? NaN);
    if (Number.isFinite(price) && price >= 0) {
      prices.push(price);
    }
    const high = Number(text(node.highPrice) ?? NaN);
    if (Number.isFinite(high) && high >= 0) {
      prices.push(high);
    }
    registrationUrl ??= httpsUrl(node.url);
  }
  if (prices.length === 0) {
    return {
      price_min: null,
      price_max: null,
      is_free: null,
      registration_url: registrationUrl,
    };
  }
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  return {
    price_min: min,
    price_max: max,
    is_free: max === 0,
    registration_url: registrationUrl,
  };
}

function stableId(parts: Array<string | null>): string {
  return createHash("sha256")
    .update(parts.map((part) => part ?? "").join("|"))
    .digest("hex")
    .slice(0, 32);
}

interface ParseOptions {
  now?: Date;
  horizonDays?: number;
}

/**
 * Extracts schema.org Event objects embedded as JSON-LD on an HTML page and
 * maps them to one-time events. Pages that only publish recurring schedules
 * (`eventSchedule`) are reported as warnings rather than guessed at.
 */
export function parseJsonLdEvents(
  html: string,
  source: SourceConfig,
  options: ParseOptions = {},
): NormalizedImport {
  const result = emptyImport();
  const now = options.now ?? new Date();
  const horizon = new Date(
    now.getTime() + (options.horizonDays ?? ONE_TIME_HORIZON_DAYS) * 86_400_000,
  );
  const seen = new Set<string>();

  for (const match of html.matchAll(
    /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
  )) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(match[1].trim());
    } catch {
      result.warnings.push("Skipped a JSON-LD block that was not valid JSON.");
      continue;
    }

    for (const node of flattenJsonLd(parsed)) {
      if (!isEventNode(node)) {
        continue;
      }
      const title = text(node.name);
      if (!title || !matchesTitleFilters(title, source.titleFilters)) {
        continue;
      }
      const status = text(node.eventStatus) ?? "";
      if (/EventCancelled|EventPostponed/i.test(status)) {
        continue;
      }
      if (node.eventSchedule && !node.startDate) {
        result.warnings.push(
          `"${title}" publishes a recurring eventSchedule in JSON-LD; add it as a series manually.`,
        );
        continue;
      }
      const start = parseDate(node.startDate);
      if (!start || start < now || start > horizon) {
        continue;
      }
      const end = parseDate(node.endDate);
      const description = normalizeDescription(text(node.description));
      const detailUrl = httpsUrl(node.url) ?? source.url;
      const externalId =
        text(node["@id"]) ??
        stableId([httpsUrl(node.url), title, start.toISOString()]);
      if (seen.has(externalId)) {
        continue;
      }
      seen.add(externalId);

      const location = firstObject(node.location);
      const geo = firstObject(location?.geo);
      const latitude = Number(text(geo?.latitude) ?? NaN);
      const longitude = Number(text(geo?.longitude) ?? NaN);
      const address = firstObject(location?.address);
      const street = text(address?.streetAddress);
      const price = priceInfo(node.offers);
      const accessibleForFree = node.isAccessibleForFree;
      const ages = parseAgeRange(description) ?? parseAgeRange(title);
      const defaults = source.defaults;

      result.events.push({
        source_id: source.id,
        external_id: externalId,
        title,
        description,
        venue_name: text(location?.name) ?? defaults.venue_name,
        address: street ?? defaults.address,
        city: defaults.city,
        state: defaults.state,
        latitude: Number.isFinite(latitude) ? latitude : defaults.latitude,
        longitude: Number.isFinite(longitude) ? longitude : defaults.longitude,
        start_datetime: start.toISOString(),
        end_datetime: end && end >= start ? end.toISOString() : null,
        min_age: ages?.min_age ?? defaults.min_age,
        max_age: ages?.max_age ?? defaults.max_age,
        price_min: price.price_min,
        price_max: price.price_max,
        is_free:
          accessibleForFree === true ||
          price.is_free ||
          (price.is_free === null && defaults.is_free),
        indoor_outdoor: defaults.indoor_outdoor,
        category: inferCategory(title, defaults.category),
        registration_required:
          defaults.registration_required || price.registration_url !== null,
        registration_url: price.registration_url,
        image_url: httpsUrl(node.image),
        source_name: source.name,
        source_url: detailUrl,
        last_verified_at: now.toISOString(),
      });
    }
  }

  return result;
}

/** Hash of the visible text of a page, used to detect changes on feedless sites. */
export function contentHash(html: string): string {
  const visible = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return createHash("sha256").update(visible).digest("hex");
}
