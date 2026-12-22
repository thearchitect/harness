// The mechanical metrics of a cell, read from its session as the hub stored it (session.jsonl): what
// the model spent, what it looked at, and the plan it ended with — its size, its form, and whether
// what it cites exists in the repository it planned for. Nothing here judges the plan's content: that
// is the judge's (judge.ts); these are counts anyone can check.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CellResult } from "./run/cell.ts";

type ContentPart = { type: string; text?: string; thinking?: string; name?: string; arguments?: Record<string, unknown> };
type Message = { role: string; content: string | ContentPart[]; usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } } };

/** The form of a text: how much of it is bullets, nested bullets, prose; how dense in code. */
export type Form = {
  words: number;
  /** Shares of the words, in percent. */
  bullets: number;
  nested: number;
  prose: number;
  /** Words per bullet or paragraph: how long its thoughts are. */
  unit: number;
  /** Code spans per 100 words, and the distinct ones. */
  code: number;
  symbols: number;
};

export type Citations = { paths: number; pathsFound: number; identifiers: number; identifiersFound: number; missing: string[] };

export type CellMetrics = {
  turns: number;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number };
  /** Tool calls by name, and the files the model read (read's paths, distinct). */
  tools: Record<string, number>;
  filesRead: number;
  /** Each turn's last answer: its form. */
  answers: Form[];
  /** The last turn's answer: the plan the conversation ended with. */
  plan: Form & { citations: Citations; questions: number };
};

function words(lines: string[]): number {
  return lines
    .join(" ")
    .split(/\s+/)
    .filter((word) => /[\p{L}\d]/u.test(word)).length;
}

/** The form of an answer (the same measure the shallow-plans analysis used). */
export function formOf(text: string): Form {
  const lines = text
    .replace(/```[\s\S]*?```/g, "")
    .split("\n")
    .filter((line) => line.trim() !== "");
  const bullet = /^\s*(?:[-*]|\d+\.)\s/;
  const bullets = lines.filter((line) => bullet.test(line));
  const nested = lines.filter((line) => /^\s{2,}(?:[-*]|\d+\.)\s/.test(line));
  const prose = lines.filter((line) => !bullet.test(line) && !/^\s*#|^\s*\|/.test(line));
  const total = words(lines);
  const spans = text.match(/`[^`\n]+`/g) ?? [];
  const share = (part: string[]): number => (words(part) / (total || 1)) * 100;
  return {
    words: total,
    bullets: share(bullets),
    nested: share(nested),
    prose: share(prose),
    unit: words([...bullets, ...prose]) / (bullets.length + prose.length || 1),
    code: (spans.length / (total || 1)) * 100,
    symbols: new Set(spans).size,
  };
}

/** Questions left to the operator: sentences that end with a question mark, outside code. */
export function questionsOf(text: string): number {
  return (text.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "").match(/[^\s?][^?\n]*\?/g) ?? []).length;
}

/**
 * What a plan cites in code spans, checked against the checkout: a path (a span with a slash or a
 * file's extension, a `:line` dropped) exists; an identifier (`name`, `Type.member`, `call()`) is a
 * word git grep finds. Other spans (commands, values) are not counted.
 */
export function citationsOf(text: string, checkout: string): Citations {
  const spans = [...new Set((text.match(/`[^`\n]+`/g) ?? []).map((span) => span.slice(1, -1).trim()))];
  const result: Citations = { paths: 0, pathsFound: 0, identifiers: 0, identifiersFound: 0, missing: [] };
  for (const span of spans) {
    const path = span.replace(/:\d+(?:[-–]\d+)?$/, "");
    if (/^[\w.@~-]+(?:\/[\w.@-]+)+\/?$/.test(path) || /^[\w-]+\.(?:ts|tsx|js|mjs|json|md|nix|yaml|yml|sh|c|go|rs|py)$/.test(path)) {
      result.paths++;
      const found = existsSync(join(checkout, path)) || gitFinds(checkout, ["ls-files", "--", `*${path}`]);
      if (found) {
        result.pathsFound++;
      } else {
        result.missing.push(span);
      }
    } else if (/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*(?:\(\))?$/.test(span) && /[A-Z_]|[a-z][A-Z]|\(\)|\./.test(span)) {
      result.identifiers++;
      const word = span.replace(/\(\)$/, "").split(".").at(-1) ?? span;
      if (gitFinds(checkout, ["grep", "-q", "-w", "-F", "--", word])) {
        result.identifiersFound++;
      } else {
        result.missing.push(span);
      }
    } else {
      // a command, a value, a phrase: not a citation to check
    }
  }
  return result;
}

/** Whether a git command in the checkout finds something (exit 0 with output, or grep -q's 0). */
function gitFinds(checkout: string, args: string[]): boolean {
  try {
    const output = execFileSync("git", ["-C", checkout, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return args[0] === "grep" || output.trim() !== "";
  } catch {
    // git grep exits 1 when it finds nothing
    return false;
  }
}

/** The messages of a stored session, in order. */
function messagesOf(sessionFile: string): Message[] {
  return readFileSync(sessionFile, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as { type: string; message?: Message })
    .flatMap((entry) => (entry.type === "message" && entry.message !== undefined ? [entry.message] : []));
}

function textOf(message: Message): string {
  if (typeof message.content === "string") {
    return message.content;
  } else {
    return message.content
      .filter((part) => part.type === "text")
      .map((part) => part.text ?? "")
      .join("\n");
  }
}

/** The columns of a run's metrics.csv: one row per finished cell. */
const COLUMNS = ["cell", "case", "model", "set", "repeat", "seconds", "input", "output", "cacheRead", "cost", "toolCalls", "filesRead", "planWords", "planBullets", "planNested", "planCode", "planSymbols", "paths", "pathsFound", "identifiers", "identifiersFound", "questions"] as const;

/**
 * Every finished cell of a run measured: its metrics.json beside its session, and the run's
 * metrics.csv. Returns how many cells were measured.
 */
export function measureRun(runDir: string): number {
  const cellsDir = join(runDir, "cells");
  const rows: string[] = [COLUMNS.join(",")];
  for (const name of readdirSync(cellsDir).sort()) {
    const dir = join(cellsDir, name);
    const resultFile = join(dir, "result.json");
    if (!existsSync(resultFile) || (JSON.parse(readFileSync(resultFile, "utf8")) as CellResult).status !== "done") {
      continue; // not finished: nothing to measure
    } else {
      const result = JSON.parse(readFileSync(resultFile, "utf8")) as CellResult;
      const { cwd } = JSON.parse(readFileSync(join(dir, "cell.json"), "utf8")) as { cwd: string };
      const metrics = cellMetrics(join(dir, "session.jsonl"), cwd);
      writeFileSync(join(dir, "metrics.json"), `${JSON.stringify(metrics, null, 2)}\n`);
      const seconds = Math.round((Date.parse(result.endedAt) - Date.parse(result.startedAt)) / 1000);
      const calls = Object.values(metrics.tools).reduce((sum, count) => sum + count, 0);
      const { plan } = metrics;
      const row = [
        name, result.cell.caseId, result.cell.model, result.cell.set, result.cell.repeat, seconds,
        metrics.tokens.input, metrics.tokens.output, metrics.tokens.cacheRead, metrics.tokens.cost.toFixed(4), calls, metrics.filesRead,
        plan.words, plan.bullets.toFixed(1), plan.nested.toFixed(1), plan.code.toFixed(2), plan.symbols,
        plan.citations.paths, plan.citations.pathsFound, plan.citations.identifiers, plan.citations.identifiersFound, plan.questions,
      ];
      rows.push(row.join(","));
    }
  }
  writeFileSync(join(runDir, "metrics.csv"), `${rows.join("\n")}\n`);
  return rows.length - 1;
}

/** A cell's metrics from its session and the checkout it planned for. */
export function cellMetrics(sessionFile: string, checkout: string): CellMetrics {
  const messages = messagesOf(sessionFile);
  const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  const tools: Record<string, number> = {};
  const read = new Set<string>();
  const answers: string[] = [];
  let last = "";
  for (const message of messages) {
    if (message.role === "user") {
      if (last !== "") {
        answers.push(last);
      } else {
        // the first message, or a turn without an answer
      }
      last = "";
    } else if (message.role === "assistant") {
      tokens.input += message.usage?.input ?? 0;
      tokens.output += message.usage?.output ?? 0;
      tokens.cacheRead += message.usage?.cacheRead ?? 0;
      tokens.cacheWrite += message.usage?.cacheWrite ?? 0;
      tokens.cost += message.usage?.cost?.total ?? 0;
      for (const part of typeof message.content === "string" ? [] : message.content) {
        if (part.type === "toolCall" && part.name !== undefined) {
          tools[part.name] = (tools[part.name] ?? 0) + 1;
          if (part.name === "read" && typeof part.arguments?.path === "string") {
            read.add(part.arguments.path);
          } else {
            // another tool
          }
        } else {
          // text or thinking
        }
      }
      const text = textOf(message);
      last = text.trim() !== "" ? text : last;
    } else {
      // tool results, custom messages
    }
  }
  if (last !== "") {
    answers.push(last);
  } else {
    // the last turn ended without words
  }
  const plan = answers.at(-1) ?? "";
  return {
    turns: messages.filter((message) => message.role === "user").length,
    tokens,
    tools,
    filesRead: read.size,
    answers: answers.map(formOf),
    plan: { ...formOf(plan), citations: citationsOf(plan, checkout), questions: questionsOf(plan) },
  };
}
