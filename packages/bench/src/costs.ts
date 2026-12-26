// What a run cost, from the sessions it kept: every model answer of the bench's hub is an assistant
// message of some session, and every session the bench opens leaves its file in its directory
// (Conversation.close). The bench's agents run without magic-context (run/hub.ts), so no model call
// happens outside a session. The cost is pi's, from the provider's price list: on a subscription it is
// what the run would have cost, and what it took of the subscription's windows.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { codexEventLimits, responseLimits } from "#extension/core/subscription-limits.ts";
import type { LimitedProvider, Limits } from "#protocol/limits.ts";

export type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number };

/** Who a session spoke for. */
export type Role = "cell" | "judge" | "interpreter" | "author" | "compare";

export type SessionCost = {
  /** The session's directory, relative to where it was counted from. */
  dir: string;
  role: Role;
  /** The models that answered, as `provider/id`. */
  models: string[];
  total: Tokens;
  /** One per message of the operator: what answering it took. */
  turns: Tokens[];
  /** The subscription's limits as each answer told them (run/bench-tools.ts), in order. */
  limits: LimitReading[];
};

/** What the provider told of its subscription's windows with one answer. */
export type LimitReading = { at: number; provider: LimitedProvider; limits: Limits };

/** The session entry run/bench-tools.ts keeps the limits in. */
const LIMITS_ENTRY = "harness-bench-limits";

type Usage = { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } };
type Message = { role: string; provider?: string; model?: string; usage?: Usage };

const zero = (): Tokens => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });

export function add(sum: Tokens, more: Tokens): Tokens {
  return { input: sum.input + more.input, output: sum.output + more.output, cacheRead: sum.cacheRead + more.cacheRead, cacheWrite: sum.cacheWrite + more.cacheWrite, cost: sum.cost + more.cost };
}

/** A session's cost by the operator's messages, from its stored file. */
export function sessionCost(sessionFile: string): { models: string[]; total: Tokens; turns: Tokens[]; limits: LimitReading[] } {
  const turns: Tokens[] = [];
  const models = new Set<string>();
  const limits: LimitReading[] = [];
  for (const line of readFileSync(sessionFile, "utf8").split("\n")) {
    const entry = line.trim() === "" ? undefined : (JSON.parse(line) as { type: string; message?: Message; customType?: string; data?: { at: number; headers?: Record<string, string>; event?: unknown } });
    const message = entry?.type === "message" ? entry.message : undefined;
    if (entry?.type === "custom" && entry.customType === LIMITS_ENTRY && entry.data !== undefined) {
      const { at, headers, event } = entry.data;
      const told = headers !== undefined ? responseLimits(headers, at) : codexEventLimits(event);
      if (told === undefined) {
        // nothing readable in it
      } else if ("provider" in told) {
        limits.push({ at, provider: told.provider, limits: told.limits });
      } else {
        limits.push({ at, provider: "openai-codex", limits: told });
      }
    } else if (message?.role === "user") {
      turns.push(zero());
    } else if (message?.role === "assistant" && message.usage !== undefined) {
      const usage = message.usage;
      const spent = { input: usage.input ?? 0, output: usage.output ?? 0, cacheRead: usage.cacheRead ?? 0, cacheWrite: usage.cacheWrite ?? 0, cost: usage.cost?.total ?? 0 };
      if (turns.length === 0) {
        turns.push(zero()); // an answer before any message: counted as a turn of its own
      } else {
        // the turn of the last message
      }
      turns[turns.length - 1] = add(turns.at(-1) as Tokens, spent);
      models.add(`${message.provider ?? "?"}/${message.model ?? "?"}`);
    } else {
      // tool results, custom entries, a header: nothing spent
    }
  }
  return { models: [...models].sort(), total: turns.reduce(add, zero()), turns, limits };
}

/** How much of a provider's window a set of sessions took: what the window grew by at their answers, and what the run saw of it. */
export type WindowUse = { provider: LimitedProvider; window: number; minutes: number | undefined; first: number; last: number; grew: number; resets: number; limited: boolean };

/**
 * The windows of each provider over all `sessions`' answers in time order: each reading's growth over
 * the reading before it (a window that fell was reset: it counts from 0) goes to the session it came
 * in, when `of` takes that session. The windows are the account's: what else used it meanwhile (the
 * operator's own sessions) grows them too.
 */
export function windowUse(sessions: SessionCost[], of: (session: SessionCost) => boolean): WindowUse[] {
  const readings = sessions.flatMap((session) => session.limits.map((reading) => ({ reading, counted: of(session) }))).sort((a, b) => a.reading.at - b.reading.at);
  const uses = new Map<string, WindowUse>();
  for (const { reading, counted } of readings) {
    reading.limits.windows.forEach((window, index) => {
      const key = `${reading.provider} ${index}`;
      const use = uses.get(key);
      if (use === undefined) {
        uses.set(key, { provider: reading.provider, window: index, minutes: window.minutes, first: window.usedPercent, last: window.usedPercent, grew: 0, resets: 0, limited: reading.limits.state === "limited" && counted });
      } else {
        const reset = window.usedPercent < use.last;
        const growth = reset ? window.usedPercent : window.usedPercent - use.last;
        uses.set(key, {
          ...use,
          minutes: use.minutes ?? window.minutes,
          last: window.usedPercent,
          grew: use.grew + (counted ? growth : 0),
          resets: use.resets + (reset ? 1 : 0),
          limited: use.limited || (reading.limits.state === "limited" && counted),
        });
      }
    });
  }
  return [...uses.values()];
}

/** A window's name: its length (5h, 7d), else short and long. */
function windowName(use: WindowUse): string {
  if (use.minutes === undefined) {
    return use.window === 0 ? "short" : "long";
  } else if (use.minutes % 1440 === 0) {
    return `${use.minutes / 1440}d`;
  } else {
    return `${Math.round(use.minutes / 60)}h`;
  }
}

/** The limits' part of the cost section: each provider's windows, what the run's roles grew them by. */
function limitLines(costs: SessionCost[]): string[] {
  const all = windowUse(costs, () => true);
  if (all.length === 0) {
    return ["", "No answer told its subscription's limits (an API key, or a provider that tells none)."];
  } else {
    const byRole = (role: Role, use: WindowUse): string => {
      const found = windowUse(costs, (session) => session.role === role).find((entry) => entry.provider === use.provider && entry.window === use.window);
      return found !== undefined ? `${found.grew.toFixed(1)}%` : "–";
    };
    return [
      "",
      "### The subscriptions' limits",
      "",
      "Each window as the provider told it with every answer: where the run found and left it, what it grew by at the run's answers (a reset counts from 0), and of that what each role's answers took. The window is the account's: the operator's own sessions meanwhile grow it too.",
      "",
      "| provider | window | first | last | grew | resets | cells | judges | interpreter | reached |",
      "|---|---|---|---|---|---|---|---|---|---|",
      ...all.map(
        (use) =>
          `| ${use.provider} | ${windowName(use)} | ${Number(use.first.toFixed(1))}% | ${Number(use.last.toFixed(1))}% | ${use.grew.toFixed(1)}% | ${use.resets} | ${byRole("cell", use)} | ${byRole("judge", use)} | ${byRole("interpreter", use)} | ${use.limited ? "yes" : "no"} |`,
      ),
    ];
  }
}

/** Whose a session's directory is, by where the bench put it. */
export function roleOf(dir: string): Role {
  const parts = dir.split("/");
  const last = parts.at(-1) ?? "";
  if (/^judge-/.test(last)) {
    return "judge";
  } else if (last === "interpreter") {
    return "interpreter";
  } else if (parts.at(-2) === "cells") {
    return "cell";
  } else if (last.startsWith("compare-")) {
    return "compare";
  } else {
    return "author";
  }
}

/** Every kept session under `root`, each with its role and cost. */
export function costsUnder(root: string): SessionCost[] {
  const found: SessionCost[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isDirectory()) {
        walk(join(dir, entry.name));
      } else if (entry.name === "session.jsonl") {
        found.push({ dir: relative(root, dir), role: roleOf(dir), ...sessionCost(join(dir, entry.name)) });
      } else {
        // the session's other records
      }
    }
  };
  walk(root);
  return found;
}

const COLUMNS = ["dir", "role", "models", "turns", "input", "output", "cacheRead", "cacheWrite", "cost"] as const;

/** costs.csv of a directory (a run, or the roles' directory): one row per session, and each session's costs.json by its turns beside it. Returns the sessions. */
export function writeCosts(root: string): SessionCost[] {
  const costs = existsSync(root) ? costsUnder(root) : [];
  for (const session of costs) {
    writeFileSync(join(root, session.dir, "costs.json"), `${JSON.stringify(session, null, 2)}\n`);
  }
  const rows = costs.map((session) => [session.dir, session.role, session.models.join(" "), session.turns.length, session.total.input, session.total.output, session.total.cacheRead, session.total.cacheWrite, session.total.cost.toFixed(4)].join(","));
  writeFileSync(join(root, "costs.csv"), `${[COLUMNS.join(","), ...rows].join("\n")}\n`);
  return costs;
}

const tokens = (count: number): string => (count >= 1_000_000 ? `${(count / 1_000_000).toFixed(2)}M` : count >= 1000 ? `${Math.round(count / 1000)}k` : String(count));

/** The cost section of a run's report: the whole run, by role, by the cells' model and set. */
export function costLines(costs: SessionCost[], cellGroup: (dir: string) => string | undefined): string[] {
  const line = (label: string, sessions: SessionCost[]): string => {
    const sum = sessions.map((session) => session.total).reduce(add, zero());
    return `| ${label} | ${sessions.length} | ${tokens(sum.input)} | ${tokens(sum.output)} | ${tokens(sum.cacheRead)} | ${tokens(sum.cacheWrite)} | $${sum.cost.toFixed(2)} | $${(sum.cost / Math.max(1, sessions.length)).toFixed(2)} |`;
  };
  const lines = [
    "## Cost",
    "",
    "Tokens and the provider's list price (pi's), over every session the run kept; on a subscription the price is what it took of the subscription's windows, not what was paid.",
    "",
    "| | sessions | input | output | cache read | cache write | cost | per session |",
    "|---|---|---|---|---|---|---|---|",
    line("the whole run", costs),
  ];
  for (const role of ["cell", "judge", "interpreter"] as const) {
    const sessions = costs.filter((session) => session.role === role);
    if (sessions.length > 0) {
      lines.push(line(role === "cell" ? "cells" : role === "judge" ? "judge passes" : "interpreter", sessions));
    } else {
      // none of this role in the run
    }
  }
  const groups = new Map<string, SessionCost[]>();
  for (const session of costs.filter((cost) => cost.role === "cell")) {
    const group = cellGroup(session.dir) ?? "?";
    groups.set(group, [...(groups.get(group) ?? []), session]);
  }
  for (const [group, sessions] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(line(`cells: ${group}`, sessions));
  }
  const judges = new Map<string, SessionCost[]>();
  for (const session of costs.filter((cost) => cost.role === "judge")) {
    const judge = session.models.join(" ") || "?";
    judges.set(judge, [...(judges.get(judge) ?? []), session]);
  }
  for (const [judge, sessions] of [...judges].sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(line(`judge: ${judge}`, sessions));
  }
  return [...lines, ...limitLines(costs)];
}
