/**
 * Adapter for Revize CMS calendars (used by many New England town and
 * library sites, e.g. southberwickmaine.org). The page renders a FullCalendar
 * widget that loads its data from a JSON endpoint; each entry carries the
 * recurrence as raw iCalendar lines. We turn the JSON into a synthetic
 * VCALENDAR and reuse the generic ICS parser so recurrence semantics stay in
 * one place.
 */

export interface RevizeCalendar {
  dataUrl: string;
  webspace: string;
}

interface RevizeEvent {
  id: string;
  title: string;
  start: string;
  end?: string;
  desc?: string;
  url?: string;
  location?: string;
  rrule?: string;
}

export function detectRevizeCalendar(
  html: string,
  pageUrl: string,
): RevizeCalendar | null {
  if (!/revize_?calendar/i.test(html)) {
    return null;
  }
  const webspace = html.match(/RZ\.webspace\s*=\s*['"]([^'"]+)['"]/)?.[1];
  const base = html.match(
    /RZ\.protocolRelativeRevizeBaseUrl\s*=\s*['"]([^'"]+)['"]/,
  )?.[1];
  if (!webspace || !base) {
    return null;
  }

  const dataUrl = new URL(
    "_assets_/plugins/revizeCalendar/calendar_data_handler.php",
    pageUrl,
  );
  dataUrl.searchParams.set("webspace", webspace);
  dataUrl.searchParams.set("relative_revize_url", base);
  dataUrl.searchParams.set("protocol", "https:");
  return { dataUrl: dataUrl.toString(), webspace };
}

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n");
}

function icsLocalDateTime(value: string): string | null {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!match) {
    return null;
  }
  const [, y, m, d, hh, mm, ss = "00"] = match;
  return `${y}${m}${d}T${hh}${mm}${ss}`;
}

function decodeDescription(raw: string | undefined): string {
  if (!raw) {
    return "";
  }
  try {
    return decodeURIComponent(raw.replace(/\+/g, " "));
  } catch {
    return raw;
  }
}

/**
 * Builds a VCALENDAR from the Revize JSON payload. Floating local times are
 * kept floating so the generic parser interprets them in the source's zone.
 */
export function revizeJsonToIcs(payload: unknown): {
  ics: string;
  warnings: string[];
} {
  if (!Array.isArray(payload)) {
    throw new Error("Revize calendar endpoint did not return an event list.");
  }
  const warnings: string[] = [];
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Local Eye//Revize adapter//EN"];

  for (const item of payload as RevizeEvent[]) {
    const id = String(item.id ?? "").trim();
    const title = String(item.title ?? "").trim();
    const start = icsLocalDateTime(String(item.start ?? ""));
    if (!id || !title || !start) {
      warnings.push(`Skipped a Revize entry with no id, title, or start (${title || id || "?"}).`);
      continue;
    }
    const end = item.end ? icsLocalDateTime(String(item.end)) : null;

    lines.push("BEGIN:VEVENT");
    lines.push(`UID:${id}@revize`);
    lines.push(`SUMMARY:${escapeIcsText(title)}`);
    lines.push(`DTSTART:${start}`);
    if (end && end > start) {
      lines.push(`DTEND:${end}`);
    }
    const description = decodeDescription(item.desc).trim();
    if (description) {
      lines.push(`DESCRIPTION:${escapeIcsText(description)}`);
    }
    if (item.location?.trim()) {
      lines.push(`LOCATION:${escapeIcsText(item.location.trim())}`);
    }
    const url = String(item.url ?? "").trim();
    if (/^https?:\/\//i.test(url)) {
      lines.push(`URL:${url}`);
    }
    for (const rawLine of String(item.rrule ?? "").split(/\r?\n/)) {
      const line = rawLine.trim();
      // DTSTART/RDATE in the rrule blob duplicate the entry's own start.
      if (/^(RRULE|EXDATE)[:;]/i.test(line)) {
        lines.push(line);
      }
    }
    lines.push("END:VEVENT");
  }

  lines.push("END:VCALENDAR");
  return { ics: lines.join("\r\n"), warnings };
}
