import { formatInTimeZone } from "date-fns-tz";

import type { SourceReport } from "./scan";
import { DEFAULT_TIME_ZONE } from "./types";

const WEEKDAYS = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

function clockTime(time: string): string {
  const [hour, minute] = time.split(":").map(Number);
  const period = hour >= 12 ? "pm" : "am";
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${period}`;
}

function eventWhen(iso: string, timeZone: string): string {
  return formatInTimeZone(new Date(iso), timeZone, "EEE MMM d, yyyy h:mm a");
}

function escapeCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

export function hasReviewWork(report: SourceReport): boolean {
  return (
    report.sync.seriesNew.length > 0 ||
    report.sync.eventsNew.length > 0 ||
    report.sync.seriesUpdated.length > 0 ||
    report.sync.eventsUpdated.length > 0 ||
    report.status === "changed"
  );
}

export function renderReport(
  reports: SourceReport[],
  options: { now?: Date; timeZone?: string } = {},
): string {
  const now = options.now ?? new Date();
  const timeZone = options.timeZone ?? DEFAULT_TIME_ZONE;
  const lines: string[] = [];
  const pendingSeriesIds: string[] = [];
  const pendingEventIds: string[] = [];

  lines.push(`# Scout report — ${formatInTimeZone(now, timeZone, "MMM d, yyyy h:mm a zzz")}`);
  lines.push("");

  const needsReview = reports.filter(hasReviewWork);
  const problems = reports.filter(
    (report) => report.status === "error" || report.status === "blocked_by_robots",
  );
  const quiet = reports.filter(
    (report) => !hasReviewWork(report) && report.status === "ok",
  );

  const totalNew =
    needsReview.reduce(
      (sum, report) => sum + report.sync.seriesNew.length + report.sync.eventsNew.length,
      0,
    );
  lines.push(
    `**${totalNew} new item${totalNew === 1 ? "" : "s"} to review** across ${needsReview.length} source${needsReview.length === 1 ? "" : "s"}; ${problems.length} problem${problems.length === 1 ? "" : "s"}; ${quiet.length} quiet.`,
  );
  lines.push("");

  if (needsReview.length > 0) {
    lines.push("## Needs review");
    lines.push("");
    for (const report of needsReview) {
      lines.push(`### ${report.sourceName} (\`${report.sourceId}\`)`);
      lines.push("");
      lines.push(
        `Source: ${report.url}${report.feedUrl && report.feedUrl !== report.url ? ` → feed ${report.feedUrl}` : ""}`,
      );
      lines.push("");

      if (report.status === "changed") {
        lines.push(
          "- 👀 **Page changed** since the last scan and has no calendar feed — open it and check for new events.",
        );
        lines.push("");
      }

      if (report.sync.seriesNew.length > 0) {
        lines.push("**New recurring series** (`recurring_event_series`, `review_status = 'pending_review'`)");
        lines.push("");
        lines.push("| Title | When | From | Until | Ages | Category | id |");
        lines.push("|---|---|---|---|---|---|---|");
        for (const series of report.sync.seriesNew) {
          pendingSeriesIds.push(series.id);
          const when =
            series.recurrence_frequency === "weekly"
              ? `${WEEKDAYS[series.day_of_week ?? 0]}s ${clockTime(series.start_time)} (${series.duration_minutes} min)`
              : `Day ${series.day_of_month} monthly ${clockTime(series.start_time)} (${series.duration_minutes} min)`;
          const ages =
            series.min_age == null && series.max_age == null
              ? "—"
              : `${series.min_age ?? 0}–${series.max_age ?? "+"}`;
          lines.push(
            `| ${escapeCell(series.title)} | ${when} | ${series.start_date} | ${series.end_date ?? "open"} | ${ages} | ${series.category} | \`${series.id}\` |`,
          );
        }
        lines.push("");
      }

      if (report.sync.eventsNew.length > 0) {
        lines.push("**New one-time events** (`events`, `status = 'pending_review'`)");
        lines.push("");
        lines.push("| Title | When | Ages | Category | Link | id |");
        lines.push("|---|---|---|---|---|---|");
        for (const event of report.sync.eventsNew) {
          pendingEventIds.push(event.id);
          const ages =
            event.min_age == null && event.max_age == null
              ? "—"
              : `${event.min_age ?? 0}–${event.max_age ?? "+"}`;
          lines.push(
            `| ${escapeCell(event.title)} | ${eventWhen(event.start_datetime, timeZone)} | ${ages} | ${event.category} | [source](${event.source_url}) | \`${event.id}\` |`,
          );
        }
        lines.push("");
      }

      const updates = [
        ...report.sync.seriesUpdated.map((item) => ({ ...item, kind: "series" })),
        ...report.sync.eventsUpdated.map((item) => ({ ...item, kind: "event" })),
      ];
      if (updates.length > 0) {
        lines.push("**Updated** (content refreshed, review status untouched)");
        lines.push("");
        for (const item of updates) {
          lines.push(
            `- ✏️ ${item.kind} “${item.title}” — changed ${item.changedFields.join(", ")} (\`${item.id}\`)`,
          );
        }
        lines.push("");
      }

      if (report.warnings.length > 0) {
        lines.push("<details><summary>Warnings</summary>");
        lines.push("");
        for (const warning of report.warnings) {
          lines.push(`- ${warning}`);
        }
        lines.push("");
        lines.push("</details>");
        lines.push("");
      }
    }
  }

  if (problems.length > 0) {
    lines.push("## Problems");
    lines.push("");
    for (const report of problems) {
      const label =
        report.status === "blocked_by_robots"
          ? "🚫 blocked by robots.txt — ask the venue for a calendar feed URL"
          : `❌ ${report.error ?? "unknown error"}`;
      lines.push(`- **${report.sourceName}** (\`${report.sourceId}\`): ${label}`);
    }
    lines.push("");
  }

  if (quiet.length > 0) {
    lines.push(`## Nothing new (${quiet.length})`);
    lines.push("");
    lines.push(
      quiet
        .map((report) => `\`${report.sourceId}\`${report.detectedKind ? ` (${report.detectedKind})` : ""}`)
        .join(", "),
    );
    lines.push("");
    const quietWarnings = quiet.filter((report) => report.warnings.length > 0);
    if (quietWarnings.length > 0) {
      lines.push("<details><summary>Warnings from quiet sources</summary>");
      lines.push("");
      for (const report of quietWarnings) {
        for (const warning of report.warnings) {
          lines.push(`- \`${report.sourceId}\`: ${warning}`);
        }
      }
      lines.push("");
      lines.push("</details>");
      lines.push("");
    }
  }

  if (pendingSeriesIds.length > 0 || pendingEventIds.length > 0) {
    lines.push("## Approve in Supabase");
    lines.push("");
    lines.push(
      "Edit any fields first in Supabase Studio, then approve (or set `rejected`) with:",
    );
    lines.push("");
    lines.push("```sql");
    if (pendingSeriesIds.length > 0) {
      lines.push("update public.recurring_event_series set review_status = 'approved'");
      lines.push(`where id in (${pendingSeriesIds.map((id) => `'${id}'`).join(", ")});`);
    }
    if (pendingEventIds.length > 0) {
      lines.push("update public.events set status = 'published'");
      lines.push(`where id in (${pendingEventIds.map((id) => `'${id}'`).join(", ")});`);
    }
    lines.push("```");
    lines.push("");
    lines.push(
      "Approved series start producing dated events on the next daily `/api/recurrences/generate` run.",
    );
    lines.push("");
  }

  return lines.join("\n");
}
