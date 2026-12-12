/**
 * Minimal robots.txt evaluator following the Robots Exclusion Protocol
 * (RFC 9309): group selection by user-agent token, longest-match rule
 * precedence with Allow winning ties, `*` wildcards and `$` end anchors.
 */

export interface RobotsRules {
  allows: string[];
  disallows: string[];
  crawlDelaySeconds: number | null;
}

export const ROBOTS_AGENT_TOKEN = "localeye-scout";

function parseGroups(text: string): Map<string, RobotsRules> {
  const groups = new Map<string, RobotsRules>();
  let currentAgents: string[] = [];
  let seenRuleSinceAgent = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) {
      continue;
    }
    const separator = line.indexOf(":");
    if (separator === -1) {
      continue;
    }
    const field = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();

    if (field === "user-agent") {
      if (seenRuleSinceAgent) {
        currentAgents = [];
        seenRuleSinceAgent = false;
      }
      const agent = value.toLowerCase();
      currentAgents.push(agent);
      if (!groups.has(agent)) {
        groups.set(agent, { allows: [], disallows: [], crawlDelaySeconds: null });
      }
      continue;
    }

    if (currentAgents.length === 0) {
      continue;
    }
    seenRuleSinceAgent = true;
    for (const agent of currentAgents) {
      const rules = groups.get(agent)!;
      if (field === "allow" && value) {
        rules.allows.push(value);
      } else if (field === "disallow") {
        if (value) {
          rules.disallows.push(value);
        }
      } else if (field === "crawl-delay") {
        const seconds = Number(value);
        if (Number.isFinite(seconds) && seconds >= 0) {
          rules.crawlDelaySeconds = seconds;
        }
      }
    }
  }
  return groups;
}

function selectGroup(
  groups: Map<string, RobotsRules>,
  agentToken: string,
): RobotsRules | null {
  const token = agentToken.toLowerCase();
  let best: { agent: string; rules: RobotsRules } | null = null;
  for (const [agent, rules] of groups) {
    if (agent !== "*" && token.startsWith(agent)) {
      if (!best || agent.length > best.agent.length) {
        best = { agent, rules };
      }
    }
  }
  return best?.rules ?? groups.get("*") ?? null;
}

function patternToRegExp(pattern: string): RegExp {
  const anchored = pattern.endsWith("$");
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const escaped = body
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${escaped}${anchored ? "$" : ""}`);
}

function matchLength(pattern: string, path: string): number {
  return patternToRegExp(pattern).test(path) ? pattern.length : -1;
}

export function parseRobots(text: string, agentToken = ROBOTS_AGENT_TOKEN) {
  const groups = parseGroups(text);
  const rules = selectGroup(groups, agentToken);

  return {
    crawlDelaySeconds: rules?.crawlDelaySeconds ?? null,
    isAllowed(url: URL | string): boolean {
      if (!rules) {
        return true;
      }
      const target = typeof url === "string" ? new URL(url) : url;
      const path = `${target.pathname}${target.search}`;
      let bestAllow = -1;
      let bestDisallow = -1;
      for (const pattern of rules.allows) {
        bestAllow = Math.max(bestAllow, matchLength(pattern, path));
      }
      for (const pattern of rules.disallows) {
        bestDisallow = Math.max(bestDisallow, matchLength(pattern, path));
      }
      if (bestDisallow === -1) {
        return true;
      }
      return bestAllow >= bestDisallow;
    },
  };
}

export type RobotsPolicy = ReturnType<typeof parseRobots>;
