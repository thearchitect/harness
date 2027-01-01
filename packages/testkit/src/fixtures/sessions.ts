// Stored sessions of a stand's home, generated (never real ones): written by pi's own
// SessionManager as an agent writes them, in the stand's project. A turn is a question and its
// answer; with `outputBytes`, a tool's call and its result of that size between them — where the
// bulk of real sessions is. Texts are lines of a seeded generator's pool, each numbered by its
// session's label and turn: a reader parses every one into a string of its own. A session may be
// named, read images (a picture of noise each, as heavy as a screenshot) and answer with Mermaid
// diagrams, spread evenly over its turns.

import { statSync } from "node:fs";
import { resolve } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { ENTRY_TYPES, writeEntry } from "#protocol/documents/entries.ts";
import { cwdSessionsDir } from "#protocol/layout.ts";
import { Logger } from "#protocol/log.ts";
import type { CommandTask } from "#protocol/tasks.ts";
import { commandOutputPath, CommandOutputWriter } from "#store/command-output.ts";
import type { StandHome } from "../stand/stand.ts";
import { png } from "./png.ts";

export type GeneratedSession = { id: string; path: string; entries: number; bytes: number };

export type GeneratedShape = {
  /** Each question's text starts with it (`<label> question <turn>`), as does its answer's. */
  label: string;
  turns: number;
  /** Each turn's tool output, about this many bytes; none when 0 (a turn of two entries, else four). */
  outputBytes: number;
  /** The generator's seed: the same seed, the same texts. */
  seed: number;
  /** Its name (a session_info entry first): the lane shows it in place of the first question. */
  name?: string;
  /** Images read (a `read` call and its result with a PNG of noise, `width`×`height`), spread over the turns. */
  images?: { count: number; width: number; height: number };
  /** Answers with a Mermaid diagram (a ```mermaid block after the answer's text), spread over the turns. */
  diagrams?: number;
  /**
   * A command task after its turns, ended, of this many lines (`<label> line <n>: <text>`): its
   * record in the journal, its lines in the session's store of output, as its agent writes them.
   */
  task?: { lines: number };
};

/** The diagrams answers draw, one kind after another; `turn` makes each its own. */
const DIAGRAMS: ((turn: number) => string)[] = [
  (turn) => `flowchart TD\n  A[turn ${turn}] --> B{ready}\n  B -->|yes| C[draw]\n  B -->|no| D[wait]\n  D --> B`,
  (turn) => `sequenceDiagram\n  participant W as window\n  participant H as hub\n  W->>H: journal_read ${turn}\n  H-->>W: entries`,
  (turn) => `pie title turn ${turn}\n  "read" : ${turn + 3}\n  "drawn" : 5\n  "left" : 2`,
  (turn) => `stateDiagram-v2\n  [*] --> loading\n  loading --> ready: page ${turn}\n  ready --> [*]`,
  (turn) => `classDiagram\n  class Planner${turn} {\n    +replan()\n  }\n  Planner${turn} --> Store`,
];

/** A diagram of the kind whose turn it is. */
function diagramOf(turn: number): string {
  const kind = DIAGRAMS[turn % DIAGRAMS.length];
  if (kind === undefined) {
    throw new Error("no diagrams to draw");
  } else {
    return kind(turn);
  }
}

/** The turns of `turns` that carry one of `count` things, spread evenly. */
function spread(turns: number, count: number): Set<number> {
  return new Set(Array.from({ length: Math.min(count, turns) }, (_, index) => Math.floor(((index + 0.5) * turns) / count)));
}

/** Task t1 of a session: its lines in the session's store of output, then its record (ended) in its journal. */
function taskOf(home: StandHome, session: SessionManager, label: string, count: number, text: (count: number) => string): void {
  const startedAt = Date.now();
  const writer = CommandOutputWriter.open(commandOutputPath(home.layout.commandOutput, session.getSessionId()), { log: new Logger("agent", () => undefined), keepAfter: 0 });
  let bytes = 0;
  try {
    const { key } = writer.begin({ kind: "task", task: "t1", toolCallId: "call-t1", command: "make check", startedAt, terminal: false });
    for (let n = 1; n <= count; n += 1) {
      const line = `${label} line ${n}: ${text(1)}`;
      const size = Buffer.byteLength(line) + 1;
      bytes += size;
      writer.line(key, { at: startedAt + n, channel: "stdout", text: line, bytes: size });
    }
    writer.ended(key, { state: "done", exitCode: 0, endedAt: startedAt + count });
  } finally {
    writer.close();
  }
  const task: CommandTask = { id: "t1", kind: "command", title: "make check", state: "done", startedAt, endedAt: startedAt + count, resultMode: "build", facts: { command: "make check", cwd: home.project, outputBytes: bytes, outputLines: count, exitCode: 0 } };
  session.appendCustomEntry(ENTRY_TYPES.task.type, writeEntry(ENTRY_TYPES.task, { task }));
}

/** A line's length in the outputs (a terminal's width, about). */
const LINE = 80;

/** The lines texts are picked from. */
const POOL = 4096;

const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

/** A session of `shape` in the home's project, written to its file entry by entry. */
export function generateSession(home: StandHome, shape: GeneratedShape): GeneratedSession {
  const session = SessionManager.create(home.project, cwdSessionsDir(home.layout.sessions, resolve(home.project)));
  const text = lines(shape.seed);
  const images = spread(shape.turns, shape.images?.count ?? 0);
  const diagrams = spread(shape.turns, shape.diagrams ?? 0);
  let entries = 0;
  if (shape.name !== undefined) {
    session.appendSessionInfo(shape.name);
    entries += 1;
  } else {
    // named by its first question
  }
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
    const image = shape.images;
    if (image !== undefined && images.has(turn)) {
      const callId = `read-${shape.seed}-${turn}`;
      const data = png(image.width, image.height, 0x40, { seed: shape.seed * 100_003 + turn }).toString("base64");
      session.appendMessage({
        role: "assistant",
        content: [{ type: "toolCall", id: callId, name: "read", arguments: { path: `${shape.label}-${turn}.png` } }],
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
        toolName: "read",
        content: [
          { type: "text", text: "Read image file [image/png]" },
          { type: "image", data, mimeType: "image/png" },
        ],
        isError: false,
        timestamp,
      });
      entries += 2;
    } else {
      // no image this turn
    }
    const diagram = diagrams.has(turn) ? `\n\n\`\`\`mermaid\n${diagramOf(turn)}\n\`\`\`` : "";
    session.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: `${shape.label} answer ${turn}: ${text(3)}${diagram}` }],
      api: "openai-completions",
      provider: "scenario",
      model: "scripted",
      usage,
      stopReason: "stop",
      timestamp,
    });
    entries += 1;
  }
  if (shape.task !== undefined) {
    taskOf(home, session, shape.label, shape.task.lines, text);
    entries += 1;
  } else {
    // no task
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
