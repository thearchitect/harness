// What a run cost, from the sessions it kept: every model answer of the bench's hub is an assistant
// message of some session, and every session the bench opens leaves its file in its directory
// (Conversation.close). The bench's agents run without magic-context (run/hub.ts), so no model call
// happens outside a session. The cost is pi's, from the provider's price list: on a subscription it is
// what the run would have cost, and what it took of the subscription's windows.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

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
};

type Usage = { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } };
type Message = { role: string; provider?: string; model?: string; usage?: Usage };

const zero = (): Tokens => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });

export function add(sum: Tokens, more: Tokens): Tokens {
  return { input: sum.input + more.input, output: sum.output + more.output, cacheRead: sum.cacheRead + more.cacheRead, cacheWrite: sum.cacheWrite + more.cacheWrite, cost: sum.cost + more.cost };
}

/** A session's cost by the operator's messages, from its stored file. */
export function sessionCost(sessionFile: string): { models: string[]; total: Tokens; turns: Tokens[] } {
  const turns: Tokens[] = [];
  const models = new Set<string>();
  for (const line of readFileSync(sessionFile, "utf8").split("\n")) {
    const entry = line.trim() === "" ? undefined : (JSON.parse(line) as { type: string; message?: Message });
    const message = entry?.type === "message" ? entry.message : undefined;
    if (message?.role === "user") {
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
  return { models: [...models].sort(), total: turns.reduce(add, zero()), turns };
}

/** Whose a session's directory is, by where the bench put it. */
export function roleOf(dir: string): Role {
  const parts = dir.split("/");
  const last = parts.at(-1) ?? "";
  if (/^judge-\d+$/.test(last)) {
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
  return lines;
}
