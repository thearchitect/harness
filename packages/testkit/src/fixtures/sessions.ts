// Stored sessions of a stand's home, generated (never real ones): written by pi's own
// SessionManager as an agent writes them, in the stand's project. A turn is a question and its
// answer; with `outputBytes`, a tool's call and its result of that size between them — where the
// bulk of real sessions is. Texts are lines of a seeded generator's pool, each numbered by its
// session's label and turn: a reader parses every one into a string of its own.

import { statSync } from "node:fs";
import { resolve } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { cwdSessionsDir } from "#protocol/layout.ts";
import type { StandHome } from "../stand/stand.ts";

export type GeneratedSession = { id: string; path: string; entries: number; bytes: number };

export type GeneratedShape = {
  /** Each question's text starts with it (`<label> question <turn>`), as does its answer's. */
  label: string;
  turns: number;
  /** Each turn's tool output, about this many bytes; none when 0 (a turn of two entries, else four). */
  outputBytes: number;
  /** The generator's seed: the same seed, the same texts. */
  seed: number;
};

/** A line's length in the outputs (a terminal's width, about). */
const LINE = 80;

/** The lines texts are picked from. */
const POOL = 4096;

const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

/** A session of `shape` in the home's project, written to its file entry by entry. */
export function generateSession(home: StandHome, shape: GeneratedShape): GeneratedSession {
  const session = SessionManager.create(home.project, cwdSessionsDir(home.layout.sessions, resolve(home.project)));
  const text = lines(shape.seed);
  let entries = 0;
  for (let turn = 0; turn < shape.turns; turn += 1) {
    const timestamp = Date.now();
    session.appendMessage({ role: "user", content: [{ type: "text", text: `${shape.label} question ${turn}: ${text(2)}` }], timestamp });
    entries += 1;
    if (shape.outputBytes > 0) {
      const callId = `call-${shape.seed}-${turn}`;
      session.appendMessage({
        role: "assistant",
        content: [{ type: "toolCall", id: callId, name: "bash", arguments: { command: `rg -n ${shape.label}-${turn} src` } }],
        api: "openai-completions",
        provider: "scenario",
        model: "scripted",
        usage,
        stopReason: "toolUse",
        timestamp,
      });
      session.appendMessage({
        role: "toolResult",
        toolCallId: callId,
        toolName: "bash",
        content: [{ type: "text", text: `${shape.label} output ${turn}\n${text(Math.ceil(shape.outputBytes / LINE))}` }],
        isError: false,
        timestamp,
      });
      entries += 2;
    } else {
      // a question and its answer alone
    }
    session.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: `${shape.label} answer ${turn}: ${text(3)}` }],
      api: "openai-completions",
      provider: "scenario",
      model: "scripted",
      usage,
      stopReason: "stop",
      timestamp,
    });
    entries += 1;
  }
  const path = session.getSessionFile();
  if (path === undefined) {
    throw new Error("pi wrote no file for a generated session");
  } else {
    return { id: session.getSessionId(), path, entries, bytes: statSync(path).size };
  }
}

/** Lines of words picked by a seeded generator (mulberry32) from a pool it made: `count` of them, joined. */
function lines(seed: number): (count: number) => string {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
  const syllables = ["ka", "lo", "mi", "ne", "ru", "sta", "tor", "vel", "xe", "qua", "dri", "pon", "sel", "gra", "fu", "zin"];
  const word = (): string => {
    const length = 1 + Math.floor(next() * 3);
    let made = "";
    for (let at = 0; at < length; at += 1) {
      made += syllables[Math.floor(next() * syllables.length)] ?? "";
    }
    return made;
  };
  const line = (): string => {
    let made = word();
    while (made.length < LINE - 8) {
      made += ` ${word()}`;
    }
    return made;
  };
  const pool = Array.from({ length: POOL }, line);
  return (count) => {
    const made: string[] = [];
    for (let at = 0; at < count; at += 1) {
      made.push(pool[Math.floor(next() * POOL)] ?? "");
    }
    return made.join("\n");
  };
}
