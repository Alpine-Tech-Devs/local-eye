import { loadEnvConfig } from "@next/env";
import { createClient } from "@supabase/supabase-js";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { hasReviewWork, renderReport } from "../lib/ingestion/scout/report";
import { scanAllSources } from "../lib/ingestion/scout/scan";
import type { Database } from "../lib/supabase/database.types";

function parseArgs(argv: string[]) {
  const args = argv[0] === "--" ? argv.slice(1) : argv;
  const options: { source?: string; out?: string } = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--source") {
      options.source = args[++index];
    } else if (arg.startsWith("--source=")) {
      options.source = arg.slice("--source=".length);
    } else if (arg === "--out") {
      options.out = args[++index];
    } else if (arg.startsWith("--out=")) {
      options.out = arg.slice("--out=".length);
    } else {
      throw new Error(
        `Unknown argument ${arg}. Usage: pnpm scout [--source <id>] [--out report.md]`,
      );
    }
  }
  return options;
}

async function main() {
  const ingestionEnv = process.env.INGEST_ENV ?? "development";
  if (ingestionEnv !== "development" && ingestionEnv !== "production") {
    throw new Error('INGEST_ENV must be either "development" or "production".');
  }
  loadEnvConfig(process.cwd(), ingestionEnv === "development");

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error(
      "Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the selected environment.",
    );
  }

  const options = parseArgs(process.argv.slice(2));
  const supabase = createClient<Database>(supabaseUrl, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: false,
    },
  });

  const reports = await scanAllSources(supabase, {
    onlySourceId: options.source,
  });
  const markdown = renderReport(reports);

  if (options.out) {
    const outPath = resolve(options.out);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, markdown, "utf8");
    console.log(`Wrote ${outPath}`);
  } else {
    console.log("");
    console.log(markdown);
  }

  const reviewCount = reports.filter(hasReviewWork).length;
  const problemCount = reports.filter(
    (report) => report.status === "error" || report.status === "blocked_by_robots",
  ).length;
  if (process.env.GITHUB_OUTPUT) {
    writeFileSync(
      process.env.GITHUB_OUTPUT,
      `needs_review=${reviewCount > 0}\nproblems=${problemCount}\n`,
      { flag: "a" },
    );
  }
  if (reports.length === 0) {
    console.warn(
      "No enabled sources found. Add rows to public.ingestion_sources to get started.",
    );
  }
}

main().catch((error: unknown) => {
  console.error("Scout run failed.", error);
  process.exitCode = 1;
});
