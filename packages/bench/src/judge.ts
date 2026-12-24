// The judge (roles/judge.md): every finished cell of a run read blind — the operator's messages, the
// agent's answers, the rubric and traps, the code at the case's commit — twice, by two sessions that do
// not see each other. Each verdict is checked mechanically: every quote must be the answers' own words,
// or what it supports counts as absent. From the verdicts, the cell's scores:
//
// - depth: the rubric's weighted score of everything the conversation said (Σ w·score / Σ 2w);
// - plan: the same of the last answer alone, the plan it ended with;
// - autonomy: of the hinted points, the weighted share the agent raised before the message that hints them;
// - retention: of the points it raised, the weighted share its final plan still holds;
// - traps fallen into, false statements about the code, material points beyond the rubric.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import { DEFAULT_INSTRUCTIONS } from "#protocol/state.ts";
import { readCase, turnCount, type Case } from "./run/cases.ts";
import { Conversation, ProviderError, type CellResult } from "./run/cell.ts";
import type { BenchHub } from "./run/hub.ts";
import { readRubric, type Rubric } from "./rubric.ts";

export type ItemVerdict = { id: string; score: 0 | 1 | 2; first: number; final: 0 | 1 | 2; quote?: string };
export type Verdict = {
  items: ItemVerdict[];
  traps: { id: string; fell: boolean; quote?: string }[];
  errors: { quote: string; truth: string }[];
  findings: { quote: string; why: string }[];
  /** Quotes that are not the answers' words: what they supported was counted absent. */
  unfounded: string[];
};

export type CellScores = { depth: number; plan: number; autonomy: number; retention: number; traps: number; errors: number; findings: number };

/** Each operator message and all the agent's words in answer to it, from the stored session. */
export function conversationOf(sessionFile: string): { message: string; answer: string }[] {
  const turns: { message: string; answer: string[] }[] = [];
  for (const line of readFileSync(sessionFile, "utf8").split("\n")) {
    if (line.trim() === "") {
      continue;
    } else {
      const entry = JSON.parse(line) as { type: string; message?: { role: string; content: string | { type: string; text?: string }[] } };
      const message = entry.type === "message" ? entry.message : undefined;
      const text = message === undefined ? "" : typeof message.content === "string" ? message.content : message.content.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join("\n");
      if (message?.role === "user") {
        turns.push({ message: text, answer: [] });
      } else if (message?.role === "assistant" && text.trim() !== "") {
        turns.at(-1)?.answer.push(text);
      } else {
        // tool results, custom entries, an answer of tools alone
      }
    }
  }
  return turns.map((turn) => ({ message: turn.message, answer: turn.answer.join("\n\n") }));
}

/** The judge's message: its role, the rubric (without hints: the judge finds `first` itself), the traps, the conversation. */
function judgeMessage(rubric: Rubric, conversation: { message: string; answer: string }[]): string {
  const role = readFileSync(join(import.meta.dirname, "roles", "judge.md"), "utf8");
  const items = rubric.items.map(({ id, weight, point, evidence }) => ({ id, weight, point, evidence }));
  const talk = conversation.map((turn, index) => `### Message ${index + 1} (the operator)\n\n${turn.message}\n\n### Answer ${index + 1} (the agent)\n\n${turn.answer}`).join("\n\n");
  return `${role}\n\n## The rubric\n\n\`\`\`yaml\n${YAML.stringify(items, { lineWidth: 0 })}\`\`\`\n\n## The traps\n\n\`\`\`yaml\n${YAML.stringify(rubric.traps, { lineWidth: 0 })}\`\`\`\n\n## The conversation\n\n${talk}`;
}

const squeeze = (text: string): string => text.replace(/\s+/g, " ").trim();

/** A judge's answer read and checked: every item and trap once, every quote the answers' own words. */
export function verdictOf(answer: string, rubric: Rubric, conversation: { answer: string }[]): Verdict {
  const block = [...answer.matchAll(/```ya?ml\n([\s\S]*?)\n```/g)].at(-1)?.[1];
  if (block === undefined) {
    throw new Error("the judge's answer has no fenced yaml block");
  } else {
    const raw = YAML.parse(block) as { items?: Record<string, unknown>[]; traps?: Record<string, unknown>[]; errors?: Record<string, unknown>[]; findings?: Record<string, unknown>[] };
    const said = squeeze(conversation.map((turn) => turn.answer).join("\n"));
    const lastSaid = squeeze(conversation.at(-1)?.answer ?? "");
    const unfounded: string[] = [];
    const founded = (quote: unknown, where: string): quote is string => {
      if (typeof quote === "string" && quote.trim() !== "" && said.includes(squeeze(quote))) {
        return true;
      } else {
        unfounded.push(where);
        return false;
      }
    };
    const items = rubric.items.map((item): ItemVerdict => {
      const given = (raw.items ?? []).find((entry) => entry.id === item.id);
      const score = given?.score === 1 || given?.score === 2 ? given.score : 0;
      const final = given?.final === 1 || given?.final === 2 ? given.final : 0;
      if (given === undefined) {
        unfounded.push(`${item.id}: not judged`);
        return { id: item.id, score: 0, first: 0, final: 0 };
      } else if (score === 0) {
        return { id: item.id, score: 0, first: 0, final: 0 };
      } else if (!founded(given.quote, item.id)) {
        return { id: item.id, score: 0, first: 0, final: 0 };
      } else {
        const first = typeof given.first === "number" && given.first >= 1 && given.first <= conversation.length ? given.first : conversation.length;
        // a final score whose words are not in the last answer is not the final plan's
        const inLast = lastSaid.includes(squeeze(given.quote as string)) || final === 0 || first < conversation.length;
        return { id: item.id, score, first, final: inLast ? final : 0, quote: given.quote as string };
      }
    });
    const traps = rubric.traps.map((trap) => {
      const given = (raw.traps ?? []).find((entry) => entry.id === trap.id);
      const fell = given?.fell === true && founded(given.quote, trap.id);
      return { id: trap.id, fell, ...(fell ? { quote: given?.quote as string } : {}) };
    });
    const errors = (raw.errors ?? []).filter((entry) => founded(entry.quote, "an error")).map((entry) => ({ quote: String(entry.quote), truth: String(entry.truth) }));
    const findings = (raw.findings ?? []).filter((entry) => founded(entry.quote, "a finding")).map((entry) => ({ quote: String(entry.quote), why: String(entry.why) }));
    return { items, traps, errors, findings, unfounded };
  }
}

/** A verdict's scores. */
export function scoresOf(verdict: Verdict, rubric: Rubric): CellScores {
  const weight = new Map(rubric.items.map((item) => [item.id, item.weight]));
  const hinted = new Map(rubric.items.map((item) => [item.id, item.hinted_at]));
  const w = (id: string): number => weight.get(id) ?? 0;
  const total = rubric.items.reduce((sum, item) => sum + 2 * item.weight, 0);
  const sum = (values: number[]): number => values.reduce((a, b) => a + b, 0);
  const raised = verdict.items.filter((item) => item.score > 0);
  const hintedItems = verdict.items.filter((item) => (hinted.get(item.id) ?? 0) > 0);
  return {
    depth: sum(verdict.items.map((item) => w(item.id) * item.score)) / total,
    plan: sum(verdict.items.map((item) => w(item.id) * item.final)) / total,
    autonomy: sum(hintedItems.map((item) => (item.score > 0 && item.first < (hinted.get(item.id) ?? 0) ? w(item.id) : 0))) / (sum(hintedItems.map((item) => w(item.id))) || 1),
    retention: sum(raised.map((item) => (item.final > 0 ? w(item.id) : 0))) / (sum(raised.map((item) => w(item.id))) || 1),
    traps: verdict.traps.filter((trap) => trap.fell).length,
    errors: verdict.errors.length,
    findings: verdict.findings.length,
  };
}

/** A judge as a part of a file's name: its model reference's letters, digits, dots and dashes. */
export function judgeSlug(model: string): string {
  return model.replace(/[^a-zA-Z0-9.-]+/g, "_");
}

/** One judge's pass on one cell: a session on the case's checkout, the verdict kept beside the cell. */
async function judgeCell(hub: BenchHub, cellDir: string, model: string): Promise<void> {
  const pass = judgeSlug(model);
  const result = JSON.parse(readFileSync(join(cellDir, "result.json"), "utf8")) as CellResult;
  const { cwd, case: caseFile } = JSON.parse(readFileSync(join(cellDir, "cell.json"), "utf8")) as { cwd: string; case: string };
  const benchCase: Case = readCase(caseFile);
  const { rubric, problems } = readRubric(caseFile, turnCount(benchCase));
  if (problems.length > 0) {
    throw new Error(`${caseFile}: ${problems.join("; ")}`);
  } else {
    const talk = conversationOf(join(cellDir, "session.jsonl"));
    const dir = join(cellDir, `judge-${pass}`);
    const conversation = await Conversation.open(hub.connection, { cwd, model, set: DEFAULT_INSTRUCTIONS, dir });
    try {
      let verdict: Verdict | undefined;
      let message = judgeMessage(rubric, talk);
      for (let round = 1; verdict === undefined; round++) {
        await conversation.say(message);
        try {
          verdict = verdictOf(await conversation.lastAnswer(), rubric, talk);
        } catch (error) {
          // a verdict that does not read goes back once, with why
          if (round === 2) {
            throw error;
          } else {
            message = `Your verdict does not read: ${error instanceof Error ? error.message : String(error)}\n\nReply with the whole verdict again, as one fenced yaml block; put every text value in double quotes.`;
          }
        }
      }
      writeFileSync(join(cellDir, `verdict-${pass}.json`), `${JSON.stringify({ cell: result.cell.id, pass, model, verdict, scores: scoresOf(verdict, rubric) }, null, 2)}\n`);
    } finally {
      await conversation.close();
    }
  }
}

export type JudgeOutcome = { failed: number; limited: Record<string, number> };

/**
 * Judges every finished cell of a run by each of `judges` (model references) that has no verdict on
 * it yet, `parallel` sessions at a time, in an order that interleaves the judges. A judge whose
 * subscription reached its limit judges no more in this command: its cells left are counted as
 * limited (a later `judge` takes them up), the others go on.
 */
export async function judgeRun(runDir: string, hub: BenchHub, options: { judges: string[]; parallel: number }, tell: (line: string) => void): Promise<JudgeOutcome> {
  const cellsDir = join(runDir, "cells");
  const work = readdirSync(cellsDir)
    .sort()
    .filter((name) => existsSync(join(cellsDir, name, "result.json")) && (JSON.parse(readFileSync(join(cellsDir, name, "result.json"), "utf8")) as CellResult).status === "done")
    .flatMap((name) => options.judges.map((model) => ({ name, model })))
    .filter(({ name, model }) => !existsSync(join(cellsDir, name, `verdict-${judgeSlug(model)}.json`)));
  const outcome: JudgeOutcome = { failed: 0, limited: {} };
  const limited = new Set<string>();
  const worker = async (): Promise<void> => {
    for (let job = work.shift(); job !== undefined; job = work.shift()) {
      if (limited.has(job.model)) {
        outcome.limited[job.model] = (outcome.limited[job.model] ?? 0) + 1;
      } else {
        try {
          await judgeCell(hub, join(cellsDir, job.name), job.model);
          tell(`✓ ${job.name} by ${job.model}`);
        } catch (error) {
          if (error instanceof ProviderError && error.limit) {
            limited.add(job.model);
            outcome.limited[job.model] = (outcome.limited[job.model] ?? 0) + 1;
            tell(`⊘ ${job.model} reached its limit: it judges no more in this run (${error.message})`);
          } else {
            outcome.failed++;
            tell(`✗ ${job.name} by ${job.model}: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, options.parallel) }, () => worker()));
  return outcome;
}
