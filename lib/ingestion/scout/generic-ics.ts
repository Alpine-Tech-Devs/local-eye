import { formatInTimeZone, fromZonedTime, toZonedTime } from "date-fns-tz";
import ICAL from "ical.js";

import type { EventCategory } from "../../events/types";
import {
  emptyImport,
  matchesTitleFilters,
  ONE_TIME_HORIZON_DAYS,
  type NormalizedImport,
  type SeriesImport,
  type SourceConfig,
  type VenueDefaults,
} from "./types";

const CATEGORY_KEYWORDS: Array<[RegExp, EventCategory]> = [
  [/story\s?time|storytime|story hour|lap\s?sit|read[- ]aloud|book babies/i, "Storytime"],
  [/open gym|gym time|\btumbl/i, "Open Gym"],
  [/\bcrafts?\b|\barts?\b|\bpaint|\bmaker|\blego\b|\bbuild/i, "Arts & Crafts"],
  [/\bmusic|\bsing|\bconcert|\bjam\b|\brhythm|\bdance/i, "Music"],
  [/\bstem\b|\bscience|\bmath\b|\bcoding|\brobot|\bhomework|\btutoring|\bworkshop|\bclass\b/i, "Educational"],
  [/\bsoccer|\bbasketball|\bskat(e|ing)|\bsports?\b|\bswim|\byoga|\brun\b/i, "Sports"],
  [/\bfestival|\bfair\b|\bfest\b|\bparade|\bcarnival/i, "Festival"],
  [/\bfarm|\borchard|\bpumpkin|\bapple|\bhayride|\bpetting/i, "Farm"],
  [/\bnature|\bhike|\btrail|\bbird|\boutdoor|\bgarden|\bforest|\bbeach/i, "Nature"],
  [/\bmuseum|\bexhibit/i, "Museum"],
  [/\bhalloween|\bholiday|\bchristmas|\bhanukkah|\beaster|\bsanta|\begg hunt|\btree lighting/i, "Seasonal"],
  [/\bplayground|\bplay\s?group|\bplay\s?time|\bplay\s?date/i, "Playground"],
];

export function inferCategory(
  title: string,
  fallback: EventCategory,
): EventCategory {
  for (const [pattern, category] of CATEGORY_KEYWORDS) {
    if (pattern.test(title)) {
      return category;
    }
  }
  return fallback;
}

export function normalizeDescription(raw: string | null | undefined): string | null {
  if (!raw) {
    return null;
  }
  const text = raw
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
  return text.length > 0 ? text : null;
}

export function parseAgeRange(
  text: string | null,
): { min_age: number; max_age: number | null } | null {
  if (!text) {
    return null;
  }
  const range = text.match(
    /\bages?\s+(\d+(?:\.\d+)?)\s*(?:-|–|—|to|through)\s*(\d+(?:\.\d+)?)\s*(months?|mos?\.?|years?|yrs?\.?)?/i,
  );
  if (range) {
    const multiplier = /^m/i.test(range[3] ?? "") ? 1 / 12 : 1;
    const min = Number(range[1]) * multiplier;
    const max = Number(range[2]) * multiplier;
    return max >= min ? { min_age: min, max_age: max } : null;
  }
  const plus = text.match(/\bages?\s+(\d+)\s*(?:\+|and up|and older)/i);
  if (plus) {
    return { min_age: Number(plus[1]), max_age: null };
  }
  const birthToN = text.match(
    /\b(?:birth|babies|infants?|newborns?)\s*(?:-|–|to|through)\s*(?:age\s*)?(\d+)\s*(months?|years?)?/i,
  );
  if (birthToN) {
    const multiplier = /^m/i.test(birthToN[2] ?? "") ? 1 / 12 : 1;
    return { min_age: 0, max_age: Number(birthToN[1]) * multiplier };
  }
  return null;
}

function pad(value: number, width = 2) {
  return String(value).padStart(width, "0");
}

interface LocalDateTime {
  date: string;
  time: string;
  instant: Date;
}

/**
 * Resolves an iCalendar time to the source's time zone. Floating times (no
 * TZID, no Z) are interpreted in the source time zone rather than wherever
 * the scout happens to run.
 */
function toLocal(time: ICAL.Time, timeZone: string): LocalDateTime {
  const isFloating = time.zone?.tzid === "floating" || time.isDate;
  let instant: Date;
  if (isFloating) {
    instant = fromZonedTime(
      `${pad(time.year, 4)}-${pad(time.month)}-${pad(time.day)}T${pad(time.hour)}:${pad(time.minute)}:${pad(time.second)}`,
      timeZone,
    );
  } else {
    instant = time.toJSDate();
  }
  const zoned = toZonedTime(instant, timeZone);
  return {
    date: `${pad(zoned.getFullYear(), 4)}-${pad(zoned.getMonth() + 1)}-${pad(zoned.getDate())}`,
    time: `${pad(zoned.getHours())}:${pad(zoned.getMinutes())}:00`,
    instant,
  };
}

function isoDayFromIcal(day: string): number {
  const numeric = ICAL.Recur.icalDayToNumericDay(day);
  return numeric === 1 ? 7 : numeric - 1;
}

function seriesEndDate(
  rule: ICAL.Recur,
  start: ICAL.Time,
  timeZone: string,
): string | null {
  if (rule.count !== null) {
    if (rule.count < 1 || rule.count > 10_000) {
      throw new Error("Unsupported recurrence COUNT.");
    }
    const iterator = rule.iterator(start);
    let last: ICAL.Time | null = null;
    for (let index = 0; index < rule.count; index += 1) {
      const next = iterator.next();
      if (!next) {
        break;
      }
      last = next;
    }
    return last ? toLocal(last, timeZone).date : null;
  }
  return rule.until ? toLocal(rule.until, timeZone).date : null;
}

function durationMinutes(event: ICAL.Event): number | null {
  if (event.startDate.isDate || event.endDate.isDate) {
    return null;
  }
  const minutes = Math.round(
    (event.endDate.toJSDate().getTime() - event.startDate.toJSDate().getTime()) /
      60_000,
  );
  return Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440
    ? minutes
    : null;
}

function eventUrl(component: ICAL.Component, fallback: string): string {
  const raw = component.getFirstPropertyValue("url");
  if (typeof raw === "string") {
    try {
      const url = new URL(raw.trim());
      if (url.protocol === "https:" || url.protocol === "http:") {
        return url.toString();
      }
    } catch {
      // fall through to the source URL
    }
  }
  return fallback;
}

function sharedFields(
  title: string,
  description: string | null,
  defaults: VenueDefaults,
) {
  const ages = parseAgeRange(description) ?? parseAgeRange(title);
  const mentionsFree = /\bfree\b/i.test(`${title} ${description ?? ""}`);
  return {
    title,
    description,
    venue_name: defaults.venue_name,
    address: defaults.address,
    city: defaults.city,
    state: defaults.state,
    latitude: defaults.latitude,
    longitude: defaults.longitude,
    min_age: ages?.min_age ?? defaults.min_age,
    max_age: ages?.max_age ?? defaults.max_age,
    price_min: null,
    price_max: null,
    is_free: defaults.is_free || mentionsFree,
    indoor_outdoor: defaults.indoor_outdoor,
    category: inferCategory(title, defaults.category),
    registration_required:
      defaults.registration_required ||
      /registration (is )?required|register(ed)? (in advance|ahead)|sign[- ]up required/i.test(
        description ?? "",
      ),
    registration_url: null,
    image_url: null,
  };
}

interface ParseOptions {
  now?: Date;
  horizonDays?: number;
}

/**
 * Turns any iCalendar feed into recurring series (simple weekly/monthly
 * rules), one-time events (non-recurring entries within the horizon), and
 * series exceptions (EXDATE). Complex rules are expanded into one-time
 * events so nothing is silently dropped.
 */
export function parseGenericIcs(
  calendarText: string,
  source: SourceConfig,
  options: ParseOptions = {},
): NormalizedImport {
  const result = emptyImport();
  const now = options.now ?? new Date();
  const horizonDays = options.horizonDays ?? ONE_TIME_HORIZON_DAYS;
  const horizon = new Date(now.getTime() + horizonDays * 86_400_000);
  const timeZone = source.defaults.time_zone;
  const todayLocal = formatInTimeZone(now, timeZone, "yyyy-MM-dd");
  const seenExternalIds = new Set<string>();
  let expiredSeries = 0;

  let root: ICAL.Component;
  try {
    root = new ICAL.Component(ICAL.parse(calendarText));
  } catch (error) {
    throw new Error(
      `Could not parse ICS: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  for (const component of root.getAllSubcomponents("vevent")) {
    const event = new ICAL.Event(component);
    const title = (event.summary ?? "").trim();
    if (!title || !matchesTitleFilters(title, source.titleFilters)) {
      continue;
    }

    const uid = (event.uid ?? "").trim();
    if (!uid) {
      result.warnings.push(`Skipped "${title}": entry has no UID.`);
      continue;
    }
    if (component.getFirstProperty("recurrence-id")) {
      result.warnings.push(
        `Skipped a modified instance of "${title}" (RECURRENCE-ID overrides are not applied automatically).`,
      );
      continue;
    }

    const cancelled =
      String(component.getFirstPropertyValue("status") ?? "").toUpperCase() ===
        "CANCELLED" || /^\W*cancel+ed\b/i.test(title);
    const description = normalizeDescription(
      typeof event.description === "string" ? event.description : null,
    );
    const sourceUrl = eventUrl(component, source.url);
    const fields = sharedFields(title, description, source.defaults);

    const ruleProperties = component.getAllProperties("rrule");
    if (ruleProperties.length === 0) {
      if (cancelled) {
        continue;
      }
      const start = toLocal(event.startDate, timeZone);
      if (start.instant < now || start.instant > horizon) {
        continue;
      }
      let end: Date | null = null;
      if (event.startDate.isDate) {
        const endDate = event.endDate.isDate
          ? toLocal(event.endDate, timeZone)
          : null;
        end = endDate && endDate.instant > start.instant
          ? new Date(endDate.instant.getTime() - 60_000)
          : fromZonedTime(`${start.date}T23:59:00`, timeZone);
      } else if (event.endDate) {
        const candidate = toLocal(event.endDate, timeZone).instant;
        end = candidate >= start.instant ? candidate : null;
      }
      if (seenExternalIds.has(uid)) {
        result.warnings.push(`Skipped duplicate UID ${uid} ("${title}").`);
        continue;
      }
      seenExternalIds.add(uid);
      result.events.push({
        ...fields,
        source_id: source.id,
        external_id: uid,
        source_name: source.name,
        source_url: sourceUrl,
        start_datetime: start.instant.toISOString(),
        end_datetime: end ? end.toISOString() : null,
        last_verified_at: now.toISOString(),
      });
      continue;
    }

    if (ruleProperties.length > 1) {
      result.warnings.push(`Skipped "${title}": multiple RRULEs.`);
      continue;
    }
    const rule = ruleProperties[0].getFirstValue();
    if (!(rule instanceof ICAL.Recur)) {
      result.warnings.push(`Skipped "${title}": unreadable RRULE.`);
      continue;
    }
    const minutes = durationMinutes(event);
    if (minutes === null) {
      result.warnings.push(
        `Skipped recurring "${title}": all-day or invalid duration.`,
      );
      continue;
    }

    const start = toLocal(event.startDate, timeZone);
    const endDate = seriesEndDate(rule, event.startDate, timeZone);
    if (endDate && endDate < todayLocal) {
      expiredSeries += 1;
      continue;
    }
    const base: Omit<
      SeriesImport,
      | "external_id"
      | "recurrence_frequency"
      | "day_of_week"
      | "day_of_month"
    > = {
      ...fields,
      source_id: source.id,
      source_name: source.name,
      source_url: sourceUrl,
      start_date: start.date,
      end_date: endDate,
      start_time: start.time,
      duration_minutes: minutes,
      time_zone: timeZone,
      is_active: !cancelled,
    };

    const interval = rule.interval ?? 1;
    const byDay = (rule.parts.BYDAY ?? []) as string[];
    const byMonthDay = (rule.parts.BYMONTHDAY ?? []) as number[];
    const simpleWeekly =
      rule.freq === "WEEKLY" &&
      interval === 1 &&
      byDay.every((day) => /^(SU|MO|TU|WE|TH|FR|SA)$/.test(day)) &&
      (rule.parts.BYMONTH ?? []).length === 0 &&
      rule.parts.BYSETPOS === undefined;
    const simpleMonthly =
      rule.freq === "MONTHLY" &&
      interval === 1 &&
      byDay.length === 0 &&
      byMonthDay.length <= 1 &&
      (byMonthDay.length === 0 || byMonthDay[0] >= 1);

    const pushSeries = (series: SeriesImport) => {
      if (seenExternalIds.has(series.external_id)) {
        result.warnings.push(
          `Skipped duplicate UID ${series.external_id} ("${title}").`,
        );
        return;
      }
      seenExternalIds.add(series.external_id);
      result.series.push(series);
      for (const property of component.getAllProperties("exdate")) {
        for (const value of property.getValues()) {
          if (value instanceof ICAL.Time) {
            result.exceptions.push({
              external_id: series.external_id,
              occurrence_date: toLocal(value, timeZone).date,
              reason: `Excluded by ${source.name} calendar.`,
            });
          }
        }
      }
    };

    if (simpleWeekly) {
      const days =
        byDay.length > 0
          ? byDay
          : [ICAL.Recur.numericDayToIcalDay(event.startDate.dayOfWeek())];
      for (const day of days) {
        pushSeries({
          ...base,
          external_id: days.length === 1 ? uid : `${uid}#${day}`,
          recurrence_frequency: "weekly",
          day_of_week: isoDayFromIcal(day),
          day_of_month: null,
        });
      }
      continue;
    }

    if (simpleMonthly) {
      pushSeries({
        ...base,
        external_id: uid,
        recurrence_frequency: "monthly",
        day_of_week: null,
        day_of_month: byMonthDay[0] ?? event.startDate.day,
      });
      continue;
    }

    // Anything fancier (biweekly, "second Tuesday", yearly) is expanded
    // into dated one-time events inside the horizon.
    if (cancelled) {
      continue;
    }
    const iterator = event.iterator();
    let expanded = 0;
    for (
      let next = iterator.next();
      next && expanded < 400;
      next = iterator.next()
    ) {
      const occurrenceStart = toLocal(next, timeZone);
      if (occurrenceStart.instant > horizon) {
        break;
      }
      if (occurrenceStart.instant < now) {
        continue;
      }
      const externalId = `${uid}@${occurrenceStart.date}`;
      if (seenExternalIds.has(externalId)) {
        continue;
      }
      seenExternalIds.add(externalId);
      expanded += 1;
      result.events.push({
        ...fields,
        source_id: source.id,
        external_id: externalId,
        source_name: source.name,
        source_url: sourceUrl,
        start_datetime: occurrenceStart.instant.toISOString(),
        end_datetime: new Date(
          occurrenceStart.instant.getTime() + minutes * 60_000,
        ).toISOString(),
        last_verified_at: now.toISOString(),
      });
    }
    result.warnings.push(
      `"${title}" uses a ${rule.freq.toLowerCase()} rule the series model cannot store (${rule.toString()}); expanded ${expanded} dated events instead.`,
    );
  }

  if (expiredSeries > 0) {
    result.warnings.push(
      `Ignored ${expiredSeries} recurring entr${expiredSeries === 1 ? "y" : "ies"} that already ended.`,
    );
  }

  return result;
}
